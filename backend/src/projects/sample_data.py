"""US-106 & E14 (US-1401-US-1405): tagged sample projects covering all scenarios and features."""

import uuid
from dataclasses import dataclass
from itertools import pairwise

from sqlalchemy import ColumnElement, and_, delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from src.access.service import share
from src.catalogue.models import Dataset, Field, System
from src.config import settings
from src.mappings.models import Mapping, MappingSource
from src.projects.constants import SCENARIO_TEMPLATES, NodeType
from src.projects.models import Flow, FlowNode, Project
from src.questions.constants import QuestionStatus, QuestionTargetType
from src.questions.models import Question
from src.rules.models import LOOKUP_FIELDS, MappingRule


@dataclass(frozen=True)
class FieldSpec:
    path: str
    data_type: str
    length: int | None = None
    precision: int | None = None
    scale: int | None = None
    nullable: bool = True
    is_key: bool = False
    sensitive: bool = False
    description: str | None = None
    example: str | None = None


@dataclass(frozen=True)
class RuleSpec:
    target_path: str
    transform: str
    source_paths: tuple[str, ...] = ()
    rule: str = ""
    note: str | None = None
    open_question: bool = False


_F = FieldSpec
_R = RuleSpec


# Each dataset is (system name, system kind, dataset name, dataset kind, physical name, fields).
# Dot paths create the nested sample structures used by the scenarios.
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
                    _F("firstName", "string", length=50, nullable=False, example="Priya"),
                    _F("lastName", "string", length=50, nullable=False, example="Nair"),
                    _F(
                        "email",
                        "string",
                        length=254,
                        nullable=False,
                        description="Customer login and contact email",
                        example="priya@blueharbor.example",
                    ),
                    _F("postcode", "string", length=16, example="SW1A 1AA"),
                    _F("marketingOptIn", "boolean", nullable=False, example="true"),
                ],
            ),
            (
                "Customer Service",
                "api",
                "Create customer",
                "api_endpoint",
                "POST /api/v1/customers",
                [
                    _F("customer.firstName", "string", length=50, nullable=False),
                    _F("customer.lastName", "string", length=50, nullable=False),
                    _F("customer.email", "string", length=254, nullable=False, sensitive=True),
                    _F("customer.address.postcode", "string", length=16),
                    _F("customer.marketingOptIn", "boolean", nullable=False),
                    _F("customer.channel", "string", length=16, nullable=False, example="WEB"),
                ],
            ),
            (
                "Customer DB",
                "database",
                "Customer",
                "table",
                "crm.customer",
                [
                    _F(
                        "customer_id",
                        "uuid",
                        nullable=False,
                        is_key=True,
                        description="Primary customer surrogate key",
                    ),
                    _F(
                        "full_name",
                        "string",
                        length=120,
                        nullable=False,
                        sensitive=True,
                        example="Priya Nair",
                    ),
                    _F(
                        "email",
                        "string",
                        length=254,
                        nullable=False,
                        description="Normalized lower-case email",
                    ),
                    _F("postcode", "string", length=16),
                    _F("marketing_opt_in", "boolean", nullable=False),
                    _F("source_channel", "string", length=16, nullable=False),
                    _F("legacy_ref", "string", length=32),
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
                    _F("order.id", "string", length=36, nullable=False, is_key=True),
                    _F(
                        "order.customer.email", "string", length=254, nullable=False, sensitive=True
                    ),
                    _F("order.createdAt", "timestamp", nullable=False),
                    _F("order.items[].sku", "string", length=32, nullable=False),
                    _F("order.items[].quantity", "integer", nullable=False, example="2"),
                    _F(
                        "order.items[].price",
                        "integer",
                        nullable=False,
                        description="Unit price in minor currency units (cents)",
                        example="1999",
                    ),
                    _F("order.currency", "string", length=3, nullable=False, example="EUR"),
                ],
            ),
            (
                "Finance ERP",
                "application",
                "Sales order request",
                "api_endpoint",
                "POST /sales-orders",
                [
                    _F("salesOrder.externalRef", "string", length=36, nullable=False, is_key=True),
                    _F("salesOrder.customerNo", "string", length=20, nullable=False),
                    _F("salesOrder.orderDate", "date", nullable=False),
                    _F("salesOrder.lines[].itemNo", "string", length=32, nullable=False),
                    _F("salesOrder.lines[].qty", "integer", nullable=False),
                    _F(
                        "salesOrder.lines[].unitPrice",
                        "decimal",
                        precision=12,
                        scale=2,
                        nullable=False,
                    ),
                    _F("salesOrder.currency", "string", length=3, nullable=False),
                    _F("salesOrder.salesChannel", "string", length=16, nullable=False),
                    _F("salesOrder.costCentre", "string", length=16),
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
                    _F("txn_timestamp", "timestamp", nullable=False),
                    _F("store_code", "string", length=16, nullable=False, is_key=True),
                    _F("sku", "string", length=32, nullable=False, is_key=True),
                    _F("qty", "integer", nullable=False),
                    _F("line_total", "decimal", precision=12, scale=2, nullable=False),
                    _F("discount", "decimal", precision=12, scale=2, nullable=False),
                ],
            ),
            (
                "BlueHarbor DWH",
                "dwh",
                "Fact sales",
                "table",
                "dwh.fact_sales",
                [
                    _F("date_key", "integer", nullable=False, is_key=True, example="20261215"),
                    _F("store_key", "integer", nullable=False, is_key=True),
                    _F("product_key", "integer", nullable=False, is_key=True),
                    _F("quantity", "integer", nullable=False),
                    _F("net_amount", "decimal", precision=14, scale=2, nullable=False),
                    _F("load_batch_id", "string", length=36, nullable=False),
                ],
            ),
            (
                "Reporting DB",
                "database",
                "Daily store sales",
                "table",
                "mart.daily_store_sales",
                [
                    _F("sales_date", "date", nullable=False, is_key=True),
                    _F("store_name", "string", length=80, nullable=False, is_key=True),
                    _F("units_sold", "integer", nullable=False),
                    _F("revenue", "decimal", precision=14, scale=2, nullable=False),
                    _F("refreshed_at", "timestamp", nullable=False),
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
                    _F("ITEM_NO", "integer", nullable=False, is_key=True, example="10042"),
                    _F("ITEM_CODE", "string", length=32, nullable=False),
                    _F(
                        "ITEM_DESC",
                        "varchar",
                        length=255,
                        nullable=False,
                        description="Legacy item description (255 chars)",
                        example="BlueHarbor Heavyweight Canvas Tote",
                    ),
                    _F("CAT_CD", "string", length=12, nullable=False),
                    _F("STATUS", "string", length=1, nullable=False, example="A"),
                    _F("WEIGHT_KG", "decimal", precision=8, scale=3),
                    _F(
                        "CREATE_DT",
                        "string",
                        length=20,
                        nullable=False,
                        description="Legacy ISO date string",
                        example="2026-01-15",
                    ),
                ],
            ),
            (
                "New Catalogue",
                "database",
                "Product",
                "table",
                "catalog.product",
                [
                    _F("product_id", "uuid", nullable=False, is_key=True),
                    _F("legacy_item_no", "integer", nullable=False),
                    _F("sku", "string", length=32, nullable=False),
                    _F(
                        "name",
                        "varchar",
                        length=120,
                        nullable=False,
                        description="Product display name (max 120 chars)",
                    ),
                    _F("category", "string", length=64, nullable=False),
                    _F("is_active", "boolean", nullable=False),
                    _F("weight_grams", "integer"),
                    _F("created_at", "date", nullable=False),
                    _F("image_url", "string", length=512),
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
                    _F("data.object.metadata.order_id", "string", length=36, nullable=False),
                    _F("data.object.id", "string", length=64, nullable=False, is_key=True),
                    _F("data.object.amount", "integer", nullable=False, example="4500"),
                    _F("data.object.currency", "string", length=3, nullable=False, example="eur"),
                    _F("data.object.payment_method_details.type", "string", length=24),
                    _F("created", "integer", nullable=False, example="1765800000"),
                ],
            ),
            (
                "Order Service",
                "api",
                "Record payment",
                "api_endpoint",
                "POST /internal/payments",
                [
                    _F("payment.orderId", "string", length=36, nullable=False),
                    _F("payment.providerRef", "string", length=64, nullable=False, is_key=True),
                    _F("payment.amount", "decimal", precision=12, scale=2, nullable=False),
                    _F("payment.currency", "string", length=3, nullable=False),
                    _F("payment.method", "string", length=16, nullable=False),
                    _F("payment.paidAt", "timestamp", nullable=False),
                    _F("payment.status", "string", length=16, nullable=False, example="PAID"),
                    _F("payment.riskScore", "decimal", precision=5, scale=2),
                ],
            ),
        ],
    ),
]

# Target path -> RuleSpec. These compact recipes mirror the PRD examples plus notes/open questions.
MAPPING_RULES: list[list[list[RuleSpec]]] = [
    [
        [
            _R("customer.firstName", "direct", ("firstName",), "Trim spaces"),
            _R("customer.lastName", "direct", ("lastName",), "Trim spaces"),
            _R("customer.email", "direct", ("email",), "Lower-case"),
            _R("customer.address.postcode", "direct", ("postcode",), "Upper-case, no spaces"),
            _R(
                "customer.marketingOptIn",
                "expression",
                ("marketingOptIn",),
                "Checked → true, else false",
            ),
            _R("customer.channel", "constant", (), "WEB"),
        ],
        [
            _R("customer_id", "expression", (), "Generated UUID on insert"),
            _R(
                "full_name",
                "concat",
                ("customer.firstName", "customer.lastName"),
                'firstName + " " + lastName',
            ),
            _R("email", "direct", ("customer.email",)),
            _R("postcode", "direct", ("customer.address.postcode",)),
            _R("marketing_opt_in", "direct", ("customer.marketingOptIn",)),
            _R("source_channel", "direct", ("customer.channel",)),
            _R("legacy_ref", "not_needed", (), "Only used for migrated customers"),
        ],
    ],
    [
        [
            _R("salesOrder.externalRef", "direct", ("order.id",)),
            _R(
                "salesOrder.customerNo",
                "lookup",
                ("order.customer.email",),
                "ERP customer number by email",
                note="Confirm whether guest checkouts map to a shared B2C customer number.",
                open_question=True,
            ),
            _R(
                "salesOrder.orderDate",
                "expression",
                ("order.createdAt",),
                "ISO timestamp → YYYY-MM-DD (Europe/Paris)",
            ),
            _R("salesOrder.lines[].itemNo", "direct", ("order.items[].sku",)),
            _R("salesOrder.lines[].qty", "direct", ("order.items[].quantity",)),
            _R(
                "salesOrder.lines[].unitPrice",
                "expression",
                ("order.items[].price",),
                "Cents ÷ 100",
            ),
            _R("salesOrder.currency", "direct", ("order.currency",)),
            _R("salesOrder.salesChannel", "constant", (), "ECOM"),
            _R("salesOrder.costCentre", "not_needed", (), "Set by ERP default rules"),
        ]
    ],
    [
        [
            _R("date_key", "expression", ("txn_timestamp",), "YYYYMMDD integer of local date"),
            _R("store_key", "lookup", ("store_code",), "Look up dwh.dim_store by store_code"),
            _R("product_key", "lookup", ("sku",), "Look up dwh.dim_product by sku; unknown → -1"),
            _R("quantity", "direct", ("qty",)),
            _R("net_amount", "expression", ("line_total", "discount"), "line_total - discount"),
            _R("load_batch_id", "expression", (), "ETL batch id"),
        ],
        [
            _R("sales_date", "expression", ("date_key",), "Convert key to date"),
            _R("store_name", "lookup", ("store_key",), "dwh.dim_store.store_name"),
            _R("units_sold", "expression", ("quantity",), "SUM per date + store"),
            _R("revenue", "expression", ("net_amount",), "SUM per date + store"),
            _R("refreshed_at", "expression", (), "Load timestamp"),
        ],
    ],
    [
        [
            _R("product_id", "expression", (), "New UUID"),
            _R("legacy_item_no", "direct", ("ITEM_NO",)),
            _R("sku", "direct", ("ITEM_CODE",), "Trim; upper-case"),
            _R(
                "name",
                "direct",
                ("ITEM_DESC",),
                "Max 120 chars (legacy is 255)",
                note="Truncate or clean long legacy descriptions before cutover.",
                open_question=True,
            ),
            _R("category", "lookup", ("CAT_CD",), "Legacy category code → new category table"),
            _R("is_active", "expression", ("STATUS",), "A → true, else false"),
            _R("weight_grams", "expression", ("WEIGHT_KG",), "x 1000, round"),
            _R(
                "created_at",
                "direct",
                ("CREATE_DT",),
                note="Source is a date string; confirm format before direct load.",
            ),
            _R("image_url", "not_needed", (), "Images loaded later by a separate job"),
        ]
    ],
    [
        [
            _R("payment.orderId", "direct", ("data.object.metadata.order_id",)),
            _R("payment.providerRef", "direct", ("data.object.id",)),
            _R("payment.amount", "expression", ("data.object.amount",), "Minor units → decimal"),
            _R("payment.currency", "direct", ("data.object.currency",), "Upper-case"),
            _R(
                "payment.method",
                "lookup",
                ("data.object.payment_method_details.type",),
                "card → CARD; paypal → PAYPAL; else OTHER",
            ),
            _R("payment.paidAt", "expression", ("created",), "Unix seconds → ISO timestamp"),
            _R("payment.status", "constant", (), "PAID"),
            _R("payment.riskScore", "not_needed", (), "Not used by Order Service"),
        ]
    ],
]

# US-1403 / US-1404 / US-1405: draft cross-project flow reusing Customer DB -> crm.customer
# through a reporting view into a file export, leaving unmapped targets for Suggest mappings.
DRAFT_FEED_DATASETS = [
    (
        "Reporting DB",
        "database",
        "Customer export view",
        "view",
        "mart.v_customer_export",
        [
            _F("customer_id", "uuid", nullable=False, is_key=True),
            _F("full_name", "string", length=120, nullable=False, sensitive=True),
            _F("email", "string", length=254, nullable=False, sensitive=True),
            _F("postcode", "string", length=16),
        ],
    ),
    (
        "Fulfilment SFTP",
        "file",
        "Customer feed CSV",
        "file",
        "outbound/customers.csv",
        [
            _F("customer_id", "uuid", nullable=False, is_key=True),
            _F("full_name", "string", length=120, nullable=False, sensitive=True),
            _F("email", "string", length=254, nullable=False, sensitive=True),
        ],
    ),
]


async def _ensure_dataset_and_fields(
    db: AsyncSession,
    systems: dict[str, System],
    system_name: str,
    system_kind: str,
    dataset_name: str,
    dataset_kind: str,
    physical_name: str | None,
    field_specs: list[FieldSpec],
) -> tuple[Dataset, dict[str, Field]]:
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
    for spec in field_specs:
        parts = spec.path.split(".")
        parent = None
        for i in range(len(parts)):
            partial = ".".join(parts[: i + 1])
            found = by_path.get(partial)
            if found is None:
                is_leaf = i == len(parts) - 1
                field = Field(
                    dataset_id=dataset.id,
                    parent_field_id=parent.id if parent else None,
                    name=parts[i].removesuffix("[]"),
                    path=partial,
                    is_array=parts[i].endswith("[]"),
                    data_type=spec.data_type if is_leaf else "object",
                    length=spec.length if is_leaf else None,
                    precision=spec.precision if is_leaf else None,
                    scale=spec.scale if is_leaf else None,
                    nullable=spec.nullable if is_leaf else True,
                    is_key=spec.is_key if is_leaf else False,
                    sensitive=spec.sensitive if is_leaf else False,
                    description=spec.description if is_leaf else None,
                    example=spec.example if is_leaf else None,
                    is_sample=True,
                )
                db.add(field)
                await db.flush()
                by_path[partial] = field
                found = field
            parent = found
    return dataset, by_path


async def _add_mappings(
    db: AsyncSession,
    flow: Flow,
    source_node: FlowNode,
    target_node: FlowNode,
    source_fields: dict[str, Field],
    target_fields: dict[str, Field],
    recipes: list[RuleSpec],
) -> None:
    for r in recipes:
        target = target_fields[r.target_path]
        mapping = Mapping(
            flow_id=flow.id,
            source_node_id=source_node.id,
            target_node_id=target_node.id,
            target_field_id=target.id,
            transform_type=r.transform,
            rule=r.rule or None,
            note=r.note,
        )
        db.add(mapping)
        await db.flush()
        db.add_all(
            MappingSource(mapping_id=mapping.id, position=position, field_id=source_fields[path].id)
            for position, path in enumerate(r.source_paths, start=1)
        )
        if r.open_question:
            db.add(
                Question(
                    id=uuid.uuid4(),
                    target_type=QuestionTargetType.MAPPING.value,
                    mapping_id=mapping.id,
                    text=(r.note or "").strip() or "Open question (sample)",
                    status=QuestionStatus.OPEN.value,
                    answer=None,
                )
            )


def _removable_field() -> ColumnElement[bool]:
    """A sample field that no mapping, flow node or reusable lookup uses and that holds no
    nested field."""
    child_field = aliased(Field)
    return and_(
        Field.is_sample,
        ~select(Mapping.id).where(Mapping.target_field_id == Field.id).exists(),
        ~select(MappingSource.mapping_id).where(MappingSource.field_id == Field.id).exists(),
        ~select(FlowNode.id).where(FlowNode.dataset_id == Field.dataset_id).exists(),
        ~select(MappingRule.id).where(Field.id.in_(LOOKUP_FIELDS)).exists(),
        ~select(child_field.id).where(child_field.parent_field_id == Field.id).exists(),
    )


async def _has_unreferenced_sample_catalogue(db: AsyncSession) -> bool:
    unreferenced_field = await db.scalar(select(Field.id).where(_removable_field()).limit(1))
    if unreferenced_field is not None:
        return True
    unreferenced_dataset = await db.scalar(
        select(Dataset.id)
        .where(
            Dataset.is_sample,
            ~select(FlowNode.id).where(FlowNode.dataset_id == Dataset.id).exists(),
            ~select(Field.id).where(Field.dataset_id == Dataset.id).exists(),
        )
        .limit(1)
    )
    if unreferenced_dataset is not None:
        return True
    unreferenced_system = await db.scalar(
        select(System.id)
        .where(
            System.is_sample,
            ~select(Dataset.id).where(Dataset.system_id == System.id).exists(),
        )
        .limit(1)
    )
    return unreferenced_system is not None


async def sample_status(db: AsyncSession) -> dict[str, int | bool]:
    count = await db.scalar(select(func.count()).select_from(Project).where(Project.is_sample)) or 0
    blueharbor_count = (
        await db.scalar(
            select(func.count())
            .select_from(Project)
            .where(Project.is_sample, Project.name.like("BlueHarbor Retail%"))
        )
        or 0
    )
    self_sample_count = (
        await db.scalar(
            select(func.count())
            .select_from(Project)
            .where(Project.is_sample, Project.name == DMG_SAMPLE_PROJECT_NAME)
        )
        or 0
    )
    loaded = count > 0 or await _has_unreferenced_sample_catalogue(db)
    return {
        "loaded": loaded,
        "project_count": count,
        "blueharbor_loaded": blueharbor_count > 0,
        "self_sample_loaded": self_sample_count > 0,
        "enabled": settings.DMG_ENABLE_SAMPLE_DATA,
    }


async def _share_systems(db: AsyncSession) -> None:
    """US-903: a sample system belongs to the sample projects whose flows use it."""
    uses = await db.execute(
        select(Flow.project_id, Dataset.system_id)
        .join(FlowNode, FlowNode.flow_id == Flow.id)
        .join(Dataset, Dataset.id == FlowNode.dataset_id)
        .join(Project, Project.id == Flow.project_id)
        .where(Project.is_sample)
        .distinct()
    )
    for project_id, system_id in uses.all():
        await share(db, project_id, [system_id])


async def load_samples(db: AsyncSession) -> dict[str, int | bool]:
    if await db.scalar(
        select(Project.id)
        .where(Project.is_sample, Project.name.like("BlueHarbor Retail%"))
        .limit(1)
    ):
        return await sample_status(db)

    systems: dict[str, System] = {
        system.name.casefold(): system
        for system in await db.scalars(select(System).where(System.is_sample))
    }
    projects_by_name: dict[str, Project] = {}
    customer_pair: tuple[Dataset, dict[str, Field]] | None = None

    # Share BlueHarbor Web Shop between sample 1 and 2, and create fields below each dataset.
    for project_name, scenario, specs in SAMPLES:
        project = Project(
            name=f"BlueHarbor Retail — {project_name}", description="Sample project", is_sample=True
        )
        db.add(project)
        await db.flush()
        projects_by_name[project_name] = project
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
            dataset, by_path = await _ensure_dataset_and_fields(
                db,
                systems,
                system_name,
                system_kind,
                dataset_name,
                dataset_kind,
                physical_name,
                field_specs,
            )
            if physical_name == "crm.customer":
                customer_pair = (dataset, by_path)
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
            await _add_mappings(
                db,
                flow,
                source_node,
                target_node,
                current_fields[hop_index],
                current_fields[hop_index + 1],
                MAPPING_RULES[scenario - 1][hop_index],
            )

    # US-1403 / US-1404 / US-1405: draft cross-project flow under Project 2 reusing crm.customer.
    if customer_pair is not None:
        cust_ds, cust_fields = customer_pair
        view_ds, view_fields = await _ensure_dataset_and_fields(
            db, systems, *DRAFT_FEED_DATASETS[0]
        )
        file_ds, file_fields = await _ensure_dataset_and_fields(
            db, systems, *DRAFT_FEED_DATASETS[1]
        )
        draft_flow = Flow(
            project_id=projects_by_name["Order sync to ERP"].id,
            name="Customer export feed",
            scenario=None,
            description="Draft outbound feed reusing Customer DB for fulfilment",
            status="draft",
        )
        db.add(draft_flow)
        await db.flush()
        draft_nodes = [
            FlowNode(
                flow_id=draft_flow.id,
                position=1,
                node_type=NodeType.DB.value,
                dataset_id=cust_ds.id,
                label=cust_ds.name,
            ),
            FlowNode(
                flow_id=draft_flow.id,
                position=2,
                node_type=NodeType.DB.value,
                dataset_id=view_ds.id,
                label=view_ds.name,
            ),
            FlowNode(
                flow_id=draft_flow.id,
                position=3,
                node_type=NodeType.FILE.value,
                dataset_id=file_ds.id,
                label=file_ds.name,
            ),
        ]
        db.add_all(draft_nodes)
        await db.flush()
        await _add_mappings(
            db,
            draft_flow,
            draft_nodes[0],
            draft_nodes[1],
            cust_fields,
            view_fields,
            [
                _R("customer_id", "direct", ("customer_id",)),
                _R("full_name", "direct", ("full_name",)),
                _R("email", "direct", ("email",)),
                _R("postcode", "direct", ("postcode",)),
            ],
        )
        # Leave customer_id and full_name unmapped in hop 2 for partial completeness & US-406.
        await _add_mappings(
            db,
            draft_flow,
            draft_nodes[1],
            draft_nodes[2],
            view_fields,
            file_fields,
            [
                _R(
                    "email",
                    "direct",
                    ("email",),
                    note="Remaining fields can be auto-suggested by name.",
                )
            ],
        )

    await _share_systems(db)
    await db.commit()
    return await sample_status(db)


DMG_SAMPLE_PROJECT_NAME = "DataMappingGen — UI → API → DB"

_DMG_FLOWS = [
    (
        "Create Project (UI → API → DB)",
        [
            (
                "DataMappingGen Web",
                "application",
                "Projects screen",
                "ui_screen",
                None,
                [
                    _F("name", "string", length=128, nullable=False),
                    _F("description", "string", length=4000, nullable=True),
                ],
            ),
            (
                "DataMappingGen API",
                "api",
                "POST /api/projects",
                "api_endpoint",
                "POST /api/projects",
                [
                    _F("name", "string", length=128, nullable=False),
                    _F("description", "string", length=4000, nullable=True),
                ],
            ),
            (
                "DataMappingGen DB",
                "database",
                "public.project",
                "table",
                "public.project",
                [
                    _F("id", "uuid", nullable=False, is_key=True),
                    _F("name", "varchar", length=128, nullable=False),
                    _F("description", "text", nullable=True),
                    _F("is_sample", "boolean", nullable=False),
                    _F("created_at", "timestamptz", nullable=False),
                ],
            ),
        ],
        [
            [
                _R("name", "direct", ("name",), "Trim whitespace"),
                _R("description", "direct", ("description",), "Blank → null"),
            ],
            [
                _R("id", "expression", (), "uuid.uuid4()"),
                _R("name", "direct", ("name",)),
                _R("description", "direct", ("description",)),
                _R("is_sample", "constant", (), "false"),
                _R("created_at", "expression", (), "now()"),
            ],
        ],
    ),
    (
        "Save Mapping Row (UI → API → DB)",
        [
            (
                "DataMappingGen Web",
                "application",
                "Mapping grid",
                "ui_screen",
                None,
                [
                    _F("targetFieldId", "uuid", nullable=False),
                    _F("sourceFieldIds", "array", nullable=True),
                    _F("transformType", "string", length=16, nullable=False),
                    _F("rule", "string", length=4000, nullable=True),
                    _F("note", "string", length=4000, nullable=True),
                    _F("openQuestion", "boolean", nullable=False),
                ],
            ),
            (
                "DataMappingGen API",
                "api",
                "PUT /api/flows/{flow_id}/hops/{source_node_id}/{target_node_id}/mappings",
                "api_endpoint",
                "PUT /api/flows/{flow_id}/hops/{source_node_id}/{target_node_id}/mappings",
                [
                    _F("target_field_id", "uuid", nullable=False),
                    _F("source_field_ids", "array", nullable=True),
                    _F("transform_type", "string", length=16, nullable=False),
                    _F("rule", "string", length=4000, nullable=True),
                    _F("note", "string", length=4000, nullable=True),
                    _F("open_question", "boolean", nullable=False),
                ],
            ),
            (
                "DataMappingGen DB",
                "database",
                "public.mapping",
                "table",
                "public.mapping",
                [
                    _F("id", "uuid", nullable=False, is_key=True),
                    _F("flow_id", "uuid", nullable=False),
                    _F("source_node_id", "uuid", nullable=False),
                    _F("target_node_id", "uuid", nullable=False),
                    _F("target_field_id", "uuid", nullable=False),
                    _F("transform_type", "varchar", length=16, nullable=False),
                    _F("rule", "text", nullable=True),
                    _F("note", "text", nullable=True),
                    _F("open_question", "boolean", nullable=False),
                ],
            ),
        ],
        [
            [
                _R("target_field_id", "direct", ("targetFieldId",)),
                _R("source_field_ids", "direct", ("sourceFieldIds",)),
                _R("transform_type", "direct", ("transformType",)),
                _R("rule", "direct", ("rule",)),
                _R("note", "direct", ("note",)),
                _R("open_question", "direct", ("openQuestion",)),
            ],
            [
                _R("id", "expression", (), "uuid.uuid4()"),
                _R("flow_id", "expression", (), "Path parameter flow_id"),
                _R("source_node_id", "expression", (), "Path parameter source_node_id"),
                _R("target_node_id", "expression", (), "Path parameter target_node_id"),
                _R("target_field_id", "direct", ("target_field_id",)),
                _R("transform_type", "direct", ("transform_type",)),
                _R("rule", "direct", ("rule",)),
                _R("note", "direct", ("note",)),
                _R("open_question", "direct", ("open_question",)),
            ],
        ],
    ),
]


async def load_datamappinggen_sample(db: AsyncSession) -> dict[str, int | bool]:
    """US-1406: seed DataMappingGen's own UI -> API -> DB reference project (is_sample=True)."""
    if await db.scalar(
        select(Project.id)
        .where(Project.is_sample, Project.name == DMG_SAMPLE_PROJECT_NAME)
        .limit(1)
    ):
        return await sample_status(db)

    systems: dict[str, System] = {
        system.name.casefold(): system
        for system in await db.scalars(select(System).where(System.is_sample))
    }
    project = Project(
        name=DMG_SAMPLE_PROJECT_NAME,
        description="Self-documentation sample: DataMappingGen UI -> API -> DB mappings",
        is_sample=True,
    )
    db.add(project)
    await db.flush()

    for flow_name, specs, hop_rules in _DMG_FLOWS:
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
            dataset, by_path = await _ensure_dataset_and_fields(
                db,
                systems,
                system_name,
                system_kind,
                dataset_name,
                dataset_kind,
                physical_name,
                field_specs,
            )
            current_datasets.append(dataset)
            current_fields.append(by_path)

        flow = Flow(
            project_id=project.id,
            name=flow_name,
            scenario=1,
            description="DataMappingGen UI → API → DB reference flow",
            status="done",
        )
        db.add(flow)
        await db.flush()

        nodes: list[FlowNode] = []
        for position, (node_type, dataset) in enumerate(
            zip(SCENARIO_TEMPLATES[1][1], current_datasets, strict=True), start=1
        ):
            node = FlowNode(
                flow_id=flow.id,
                position=position,
                node_type=node_type.value,
                dataset_id=dataset.id,
            )
            db.add(node)
            nodes.append(node)
        await db.flush()

        for (src_idx, dst_idx), rules in zip(pairwise(range(len(nodes))), hop_rules, strict=True):
            await _add_mappings(
                db,
                flow,
                nodes[src_idx],
                nodes[dst_idx],
                current_fields[src_idx],
                current_fields[dst_idx],
                rules,
            )

    await _share_systems(db)
    await db.commit()
    return await sample_status(db)


async def remove_samples(db: AsyncSession) -> dict[str, int | bool]:
    await db.execute(delete(Project).where(Project.is_sample))
    await db.flush()

    # Delete unreferenced sample fields bottom-up (leaves first) so nested parents are also removed,
    # while retaining any sample catalogue rows referenced by user-created flows/mappings.
    while True:
        res = await db.execute(delete(Field).where(_removable_field()))
        await db.flush()
        if not res.rowcount:
            break

    await db.execute(
        delete(Dataset).where(
            Dataset.is_sample,
            ~select(FlowNode.id).where(FlowNode.dataset_id == Dataset.id).exists(),
            ~select(Field.id).where(Field.dataset_id == Dataset.id).exists(),
        )
    )
    await db.flush()
    await db.execute(
        delete(System).where(
            System.is_sample, ~select(Dataset.id).where(Dataset.system_id == System.id).exists()
        )
    )
    await db.commit()
    return await sample_status(db)
