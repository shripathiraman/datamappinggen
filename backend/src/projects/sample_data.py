"""US-106: one tagged sample project for each flow scenario."""

from itertools import pairwise

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from src.catalogue.models import Dataset, Field, System
from src.mappings.models import Mapping, MappingSource
from src.projects.constants import SCENARIO_TEMPLATES
from src.projects.models import Flow, FlowNode, Project

# Each dataset is (system name, system kind, dataset name, dataset kind, physical name, fields).
# Fields are (path, type); dot paths create the nested sample structures used by the scenarios.
SAMPLES = [
    (
        "Customer sign-up",
        1,
        [
            (
                "BlueHarbor Web Shop",
                "application",
                "Sign-up screen",
                "ui_screen",
                None,
                [
                    ("firstName", "string"),
                    ("lastName", "string"),
                    ("email", "string"),
                    ("postcode", "string"),
                    ("marketingOptIn", "boolean"),
                ],
            ),
            (
                "Customer Service",
                "api",
                "Create customer",
                "api_endpoint",
                "POST /api/v1/customers",
                [
                    ("customer.firstName", "string"),
                    ("customer.lastName", "string"),
                    ("customer.email", "string"),
                    ("customer.address.postcode", "string"),
                    ("customer.marketingOptIn", "boolean"),
                    ("customer.channel", "string"),
                ],
            ),
            (
                "Customer DB",
                "database",
                "Customer",
                "table",
                "crm.customer",
                [
                    ("customer_id", "uuid"),
                    ("full_name", "string"),
                    ("email", "string"),
                    ("postcode", "string"),
                    ("marketing_opt_in", "boolean"),
                    ("source_channel", "string"),
                    ("legacy_ref", "string"),
                ],
            ),
        ],
    ),
    (
        "Order sync to ERP",
        2,
        [
            (
                "BlueHarbor Web Shop",
                "application",
                "Order response",
                "api_endpoint",
                "GET /orders/{id}",
                [
                    ("order.id", "string"),
                    ("order.customer.email", "string"),
                    ("order.createdAt", "timestamp"),
                    ("order.items[].sku", "string"),
                    ("order.items[].quantity", "integer"),
                    ("order.items[].price", "integer"),
                    ("order.currency", "string"),
                ],
            ),
            (
                "Finance ERP",
                "application",
                "Sales order request",
                "api_endpoint",
                "POST /sales-orders",
                [
                    ("salesOrder.externalRef", "string"),
                    ("salesOrder.customerNo", "string"),
                    ("salesOrder.orderDate", "date"),
                    ("salesOrder.lines[].itemNo", "string"),
                    ("salesOrder.lines[].qty", "integer"),
                    ("salesOrder.lines[].unitPrice", "decimal"),
                    ("salesOrder.currency", "string"),
                    ("salesOrder.salesChannel", "string"),
                    ("salesOrder.costCentre", "string"),
                ],
            ),
        ],
    ),
    (
        "Daily sales reporting",
        3,
        [
            (
                "Store POS",
                "database",
                "Transaction line",
                "table",
                "sales.transaction_line",
                [
                    ("txn_timestamp", "timestamp"),
                    ("store_code", "string"),
                    ("sku", "string"),
                    ("qty", "integer"),
                    ("line_total", "decimal"),
                    ("discount", "decimal"),
                ],
            ),
            (
                "BlueHarbor DWH",
                "dwh",
                "Fact sales",
                "table",
                "dwh.fact_sales",
                [
                    ("date_key", "integer"),
                    ("store_key", "integer"),
                    ("product_key", "integer"),
                    ("quantity", "integer"),
                    ("net_amount", "decimal"),
                    ("load_batch_id", "string"),
                ],
            ),
            (
                "Reporting DB",
                "database",
                "Daily store sales",
                "table",
                "mart.daily_store_sales",
                [
                    ("sales_date", "date"),
                    ("store_name", "string"),
                    ("units_sold", "integer"),
                    ("revenue", "decimal"),
                    ("refreshed_at", "timestamp"),
                ],
            ),
        ],
    ),
    (
        "Product catalogue migration",
        4,
        [
            (
                "Legacy Inventory",
                "database",
                "Item master",
                "table",
                "INV.ITEM_MASTER",
                [
                    ("ITEM_NO", "integer"),
                    ("ITEM_CODE", "string"),
                    ("ITEM_DESC", "string"),
                    ("CAT_CD", "string"),
                    ("STATUS", "string"),
                    ("WEIGHT_KG", "decimal"),
                    ("CREATE_DT", "date"),
                ],
            ),
            (
                "New Catalogue",
                "database",
                "Product",
                "table",
                "catalog.product",
                [
                    ("product_id", "uuid"),
                    ("legacy_item_no", "integer"),
                    ("sku", "string"),
                    ("name", "string"),
                    ("category", "string"),
                    ("is_active", "boolean"),
                    ("weight_grams", "integer"),
                    ("created_at", "date"),
                    ("image_url", "string"),
                ],
            ),
        ],
    ),
    (
        "Payment confirmation",
        5,
        [
            (
                "Payment provider",
                "api",
                "Payment succeeded",
                "message",
                "payment.succeeded",
                [
                    ("data.object.metadata.order_id", "string"),
                    ("data.object.id", "string"),
                    ("data.object.amount", "integer"),
                    ("data.object.currency", "string"),
                    ("data.object.payment_method_details.type", "string"),
                    ("created", "integer"),
                ],
            ),
            (
                "Order Service",
                "api",
                "Record payment",
                "api_endpoint",
                "POST /internal/payments",
                [
                    ("payment.orderId", "string"),
                    ("payment.providerRef", "string"),
                    ("payment.amount", "decimal"),
                    ("payment.currency", "string"),
                    ("payment.method", "string"),
                    ("payment.paidAt", "timestamp"),
                    ("payment.status", "string"),
                    ("payment.riskScore", "decimal"),
                ],
            ),
        ],
    ),
]

# Target path -> (transform, source paths, rule). These compact recipes mirror the PRD examples.
MAPPING_RULES = [
    [
        [
            ("customer.firstName", "direct", ["firstName"], "Trim spaces"),
            ("customer.lastName", "direct", ["lastName"], "Trim spaces"),
            ("customer.email", "direct", ["email"], "Lower-case"),
            ("customer.address.postcode", "direct", ["postcode"], "Upper-case, no spaces"),
            (
                "customer.marketingOptIn",
                "expression",
                ["marketingOptIn"],
                "Checked → true, else false",
            ),
            ("customer.channel", "constant", [], "WEB"),
        ],
        [
            ("customer_id", "expression", [], "Generated UUID on insert"),
            (
                "full_name",
                "concat",
                ["customer.firstName", "customer.lastName"],
                'firstName + " " + lastName',
            ),
            ("email", "direct", ["customer.email"], ""),
            ("postcode", "direct", ["customer.address.postcode"], ""),
            ("marketing_opt_in", "direct", ["customer.marketingOptIn"], ""),
            ("source_channel", "direct", ["customer.channel"], ""),
            ("legacy_ref", "not_needed", [], "Only used for migrated customers"),
        ],
    ],
    [
        [
            ("salesOrder.externalRef", "direct", ["order.id"], ""),
            (
                "salesOrder.customerNo",
                "lookup",
                ["order.customer.email"],
                "ERP customer number by email",
            ),
            (
                "salesOrder.orderDate",
                "expression",
                ["order.createdAt"],
                "ISO timestamp → YYYY-MM-DD (Europe/Paris)",
            ),
            ("salesOrder.lines[].itemNo", "direct", ["order.items[].sku"], ""),
            ("salesOrder.lines[].qty", "direct", ["order.items[].quantity"], ""),
            ("salesOrder.lines[].unitPrice", "expression", ["order.items[].price"], "Cents ÷ 100"),
            ("salesOrder.currency", "direct", ["order.currency"], ""),
            ("salesOrder.salesChannel", "constant", [], "ECOM"),
            ("salesOrder.costCentre", "not_needed", [], "Set by ERP default rules"),
        ]
    ],
    [
        [
            ("date_key", "expression", ["txn_timestamp"], "YYYYMMDD integer of local date"),
            ("store_key", "lookup", ["store_code"], "Look up dwh.dim_store by store_code"),
            ("product_key", "lookup", ["sku"], "Look up dwh.dim_product by sku; unknown → -1"),
            ("quantity", "direct", ["qty"], ""),
            ("net_amount", "expression", ["line_total", "discount"], "line_total - discount"),
            ("load_batch_id", "expression", [], "ETL batch id"),
        ],
        [
            ("sales_date", "expression", ["date_key"], "Convert key to date"),
            ("store_name", "lookup", ["store_key"], "dwh.dim_store.store_name"),
            ("units_sold", "expression", ["quantity"], "SUM per date + store"),
            ("revenue", "expression", ["net_amount"], "SUM per date + store"),
            ("refreshed_at", "expression", [], "Load timestamp"),
        ],
    ],
    [
        [
            ("product_id", "expression", [], "New UUID"),
            ("legacy_item_no", "direct", ["ITEM_NO"], ""),
            ("sku", "direct", ["ITEM_CODE"], "Trim; upper-case"),
            ("name", "direct", ["ITEM_DESC"], "Max 120 chars (legacy is 255)"),
            ("category", "lookup", ["CAT_CD"], "Legacy category code → new category table"),
            ("is_active", "expression", ["STATUS"], "A → true, else false"),
            ("weight_grams", "expression", ["WEIGHT_KG"], "x 1000, round"),
            ("created_at", "direct", ["CREATE_DT"], ""),
            ("image_url", "not_needed", [], "Images loaded later by a separate job"),
        ]
    ],
    [
        [
            ("payment.orderId", "direct", ["data.object.metadata.order_id"], ""),
            ("payment.providerRef", "direct", ["data.object.id"], ""),
            ("payment.amount", "expression", ["data.object.amount"], "Minor units → decimal"),
            ("payment.currency", "direct", ["data.object.currency"], "Upper-case"),
            (
                "payment.method",
                "lookup",
                ["data.object.payment_method_details.type"],
                "card → CARD; paypal → PAYPAL; else OTHER",
            ),
            ("payment.paidAt", "expression", ["created"], "Unix seconds → ISO timestamp"),
            ("payment.status", "constant", [], "PAID"),
            ("payment.riskScore", "not_needed", [], "Not used by Order Service"),
        ]
    ],
]


async def sample_status(db: AsyncSession) -> dict[str, int | bool]:
    count = await db.scalar(select(func.count()).select_from(Project).where(Project.is_sample)) or 0
    return {"loaded": count > 0, "project_count": count}


async def load_samples(db: AsyncSession) -> dict[str, int | bool]:
    if await db.scalar(select(Project.id).where(Project.is_sample).limit(1)):
        return await sample_status(db)

    systems: dict[str, System] = {
        system.name.casefold(): system
        for system in await db.scalars(select(System).where(System.is_sample))
    }
    # Share BlueHarbor Web Shop between sample 1 and 2, and create fields below each dataset.
    for project_name, scenario, specs in SAMPLES:
        project = Project(
            name=f"BlueHarbor Retail — {project_name}", description="Sample project", is_sample=True
        )
        db.add(project)
        await db.flush()
        current_datasets: list[Dataset] = []
        current_fields: list[dict[str, Field]] = []
        for (
            system_name,
            system_kind,
            dataset_name,
            dataset_kind,
            physical_name,
            field_specs,
        ) in specs:
            key = system_name.casefold()
            system = systems.get(key)
            if system is None:
                system = System(
                    name=system_name, kind=system_kind, owner="BlueHarbor Retail", is_sample=True
                )
                systems[key] = system
                db.add(system)
                await db.flush()
            dataset = await db.scalar(
                select(Dataset).where(
                    Dataset.system_id == system.id,
                    func.lower(Dataset.name) == dataset_name.casefold(),
                    Dataset.is_sample,
                )
            )
            if dataset is None:
                dataset = Dataset(
                    system_id=system.id,
                    name=dataset_name,
                    kind=dataset_kind,
                    physical_name=physical_name,
                    is_sample=True,
                )
                db.add(dataset)
                await db.flush()
            by_path = {
                field.path: field
                for field in await db.scalars(
                    select(Field).where(Field.dataset_id == dataset.id, Field.is_sample)
                )
            }
            for path, data_type in field_specs:
                parts = path.split(".")
                parent = None
                for i in range(len(parts)):
                    partial = ".".join(parts[: i + 1])
                    found = by_path.get(partial)
                    if found is None:
                        field = Field(
                            dataset_id=dataset.id,
                            parent_field_id=parent.id if parent else None,
                            name=parts[i].removesuffix("[]"),
                            path=partial,
                            is_array=parts[i].endswith("[]"),
                            data_type=data_type if i == len(parts) - 1 else "object",
                            is_sample=True,
                        )
                        db.add(field)
                        await db.flush()
                        by_path[partial] = field
                        found = field
                    parent = found
            current_datasets.append(dataset)
            current_fields.append(by_path)
        flow = Flow(
            project_id=project.id,
            name=project_name,
            scenario=scenario,
            description="Sample scenario",
            status="done",
        )
        db.add(flow)
        await db.flush()
        nodes = []
        _, node_types = SCENARIO_TEMPLATES[scenario]
        for i, (node_type, dataset) in enumerate(
            zip(node_types, current_datasets, strict=True), start=1
        ):
            node = FlowNode(
                flow_id=flow.id,
                position=i,
                node_type=node_type.value,
                dataset_id=dataset.id,
                label=dataset.name,
            )
            db.add(node)
            nodes.append(node)
        await db.flush()
        for hop_index, (source_node, target_node) in enumerate(pairwise(nodes)):
            source_fields = current_fields[hop_index]
            target_fields = current_fields[hop_index + 1]
            recipes = MAPPING_RULES[scenario - 1][hop_index]
            for target_path, transform, source_paths, rule in recipes:
                target = target_fields[target_path]
                mapping = Mapping(
                    flow_id=flow.id,
                    source_node_id=source_node.id,
                    target_node_id=target_node.id,
                    target_field_id=target.id,
                    transform_type=transform,
                    rule=rule or None,
                )
                db.add(mapping)
                await db.flush()
                db.add_all(
                    MappingSource(
                        mapping_id=mapping.id, position=position, field_id=source_fields[path].id
                    )
                    for position, path in enumerate(source_paths, start=1)
                )
    await db.commit()
    return await sample_status(db)


async def remove_samples(db: AsyncSession) -> dict[str, int | bool]:
    await db.execute(delete(Project).where(Project.is_sample))
    # Retain sample catalogue rows if a non-sample flow/mapping now uses them.
    sample_fields = await db.scalars(
        select(Field).where(Field.is_sample).order_by(func.length(Field.path).desc())
    )
    for field in sample_fields:
        used_as_target = await db.scalar(
            select(Mapping.id).where(Mapping.target_field_id == field.id).limit(1)
        )
        used_as_source = await db.scalar(
            select(MappingSource.mapping_id).where(MappingSource.field_id == field.id).limit(1)
        )
        dataset_in_use = await db.scalar(
            select(FlowNode.id).where(FlowNode.dataset_id == field.dataset_id).limit(1)
        )
        has_children = await db.scalar(
            select(Field.id).where(Field.parent_field_id == field.id).limit(1)
        )
        if not used_as_target and not used_as_source and not dataset_in_use and not has_children:
            await db.delete(field)
    await db.execute(
        delete(Dataset).where(
            Dataset.is_sample,
            ~select(FlowNode.id).where(FlowNode.dataset_id == Dataset.id).exists(),
            ~select(Field.id).where(Field.dataset_id == Dataset.id).exists(),
        )
    )
    await db.execute(
        delete(System).where(
            System.is_sample, ~select(Dataset.id).where(Dataset.system_id == System.id).exists()
        )
    )
    await db.commit()
    return await sample_status(db)
