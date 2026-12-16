# Sample projects: one per scenario

These five projects belong to a made-up company, **BlueHarbor Retail**. They have three jobs:

1. **Placeholders for the success metric** until the five real projects are named (see [PRD](PRD.md#success-metrics)). They do **not** count towards the metric.
2. **Seed data** for "Load sample data" ([US-106](user-stories.md#us-106-load-sample-data--p2)).
3. **End-to-end test fixtures**: Playwright tests build each flow and check completeness reaches 100%.

Every target field in every hop is either mapped or marked "not needed", so each project meets the agreed definition of "mapped".

---

## P1 — Customer sign-up (scenario 1: UI → API → DB, 3 nodes)

| # | Node | System (kind) | Dataset |
|---|------|---------------|---------|
| 1 | UI | BlueHarbor Web Shop (application) | Sign-up screen (ui_screen) |
| 2 | API | Customer Service (api) | `POST /api/v1/customers` (api_endpoint) |
| 3 | DB | Customer DB, Postgres (database) | `crm.customer` (table) |

**Hop 1 → 2: screen → API request**

| Target (API) | Source (UI) | Transform | Rule |
|---|---|---|---|
| `customer.firstName` | First name | direct | Trim spaces |
| `customer.lastName` | Last name | direct | Trim spaces |
| `customer.email` | Email | direct | Lower-case |
| `customer.address.postcode` | Postcode | direct | Upper-case, no spaces |
| `customer.marketingOptIn` | "Send me offers" checkbox | expression | checked → true, else false |
| `customer.channel` | none | constant | `WEB` |

**Hop 2 → 3: API request → table**

| Target (DB) | Source (API) | Transform | Rule |
|---|---|---|---|
| `customer_id` | none | expression | Generated UUID on insert |
| `full_name` | `customer.firstName`, `customer.lastName` | concat | firstName + " " + lastName |
| `email` | `customer.email` | direct | |
| `postcode` | `customer.address.postcode` | direct | |
| `marketing_opt_in` | `customer.marketingOptIn` | direct | |
| `source_channel` | `customer.channel` | direct | |
| `legacy_ref` | not needed | | Only used for migrated customers |

---

## P2 — Order sync to ERP (scenario 2: App → App, 2 nodes)

| # | Node | System (kind) | Dataset |
|---|------|---------------|---------|
| 1 | API | BlueHarbor Web Shop (application) | `GET /orders/{id}` response (api_endpoint) |
| 2 | API | Finance ERP (application) | `POST /sales-orders` request (api_endpoint) |

| Target (ERP) | Source (Shop) | Transform | Rule |
|---|---|---|---|
| `salesOrder.externalRef` | `order.id` | direct | |
| `salesOrder.customerNo` | `order.customer.email` | lookup | Look up ERP customer number by email in ERP customer master |
| `salesOrder.orderDate` | `order.createdAt` | expression | ISO timestamp → `YYYY-MM-DD` (Europe/Paris) |
| `salesOrder.lines[].itemNo` | `order.items[].sku` | direct | |
| `salesOrder.lines[].qty` | `order.items[].quantity` | direct | |
| `salesOrder.lines[].unitPrice` | `order.items[].price` | expression | Cents → decimal (÷ 100) |
| `salesOrder.currency` | `order.currency` | direct | |
| `salesOrder.salesChannel` | none | constant | `ECOM` |
| `salesOrder.costCentre` | not needed | | Set by ERP default rules |

---

## P3 — Daily sales reporting (scenario 3: Source DB → DWH → Destination DB, 3 nodes)

| # | Node | System (kind) | Dataset |
|---|------|---------------|---------|
| 1 | DB | Store POS, SQL Server (database) | `sales.transaction_line` (table) |
| 2 | DB | BlueHarbor DWH (dwh) | `dwh.fact_sales` (table) |
| 3 | DB | Reporting DB, Postgres (database) | `mart.daily_store_sales` (table) |

**Hop 1 → 2: POS → DWH**

| Target (DWH) | Source (POS) | Transform | Rule |
|---|---|---|---|
| `date_key` | `txn_timestamp` | expression | `YYYYMMDD` integer of local date |
| `store_key` | `store_code` | lookup | `dwh.dim_store` by store_code |
| `product_key` | `sku` | lookup | `dwh.dim_product` by sku; unknown → -1 |
| `quantity` | `qty` | direct | |
| `net_amount` | `line_total`, `discount` | expression | line_total − discount |
| `load_batch_id` | none | expression | ETL batch id |

**Hop 2 → 3: DWH → reporting mart**

| Target (mart) | Source (DWH) | Transform | Rule |
|---|---|---|---|
| `sales_date` | `date_key` | expression | Convert key to date |
| `store_name` | `store_key` | lookup | `dwh.dim_store.store_name` |
| `units_sold` | `quantity` | expression | SUM per date + store |
| `revenue` | `net_amount` | expression | SUM per date + store |
| `refreshed_at` | none | expression | Load timestamp |

---

## P4 — Product catalogue migration (scenario 4: Source DB → Destination DB, 2 nodes)

| # | Node | System (kind) | Dataset |
|---|------|---------------|---------|
| 1 | DB | Legacy Inventory, Oracle (database) | `INV.ITEM_MASTER` (table) |
| 2 | DB | New Catalogue, Postgres (database) | `catalog.product` (table) |

| Target (new) | Source (legacy) | Transform | Rule |
|---|---|---|---|
| `product_id` | none | expression | New UUID; keep old id in `legacy_item_no` |
| `legacy_item_no` | `ITEM_NO` | direct | |
| `sku` | `ITEM_CODE` | direct | Trim; upper-case |
| `name` | `ITEM_DESC` | direct | Max 120 chars (legacy is 255: length warning expected) |
| `category` | `CAT_CD` | lookup | Legacy category code → new category table |
| `is_active` | `STATUS` | expression | `A` → true, else false |
| `weight_grams` | `WEIGHT_KG` | expression | × 1000, round |
| `created_at` | `CREATE_DT` | direct | |
| `image_url` | not needed | | Images loaded later by a separate job |

---

## P5 — Payment confirmation (scenario 5: Source API → Destination API, 2 nodes)

| # | Node | System (kind) | Dataset |
|---|------|---------------|---------|
| 1 | API | Payment provider (api) | `payment.succeeded` webhook payload (message) |
| 2 | API | Order Service (api) | `POST /internal/payments` request (api_endpoint) |

| Target (internal) | Source (webhook) | Transform | Rule |
|---|---|---|---|
| `payment.orderId` | `data.object.metadata.order_id` | direct | |
| `payment.providerRef` | `data.object.id` | direct | |
| `payment.amount` | `data.object.amount` | expression | Minor units → decimal |
| `payment.currency` | `data.object.currency` | direct | Upper-case |
| `payment.method` | `data.object.payment_method_details.type` | lookup | `card` → CARD, `paypal` → PAYPAL, else OTHER |
| `payment.paidAt` | `created` | expression | Unix seconds → ISO timestamp |
| `payment.status` | none | constant | `PAID` |
| `payment.riskScore` | not needed | | Not used by Order Service |

---

## What these samples exercise

| Feature | Where |
|---|---|
| Nested JSON paths and arrays | P1 API, P2 lines[], P5 webhook |
| All five transform types | direct, concat (P1), lookup (P2, P3, P4, P5), constant (P1, P2, P5), expression (all) |
| "Not needed" fields | P1, P2, P4, P5 |
| Length & type mismatch warnings | P4 `name` (255 → 120), P4 `created_at` (string → date) |
| Mapping notes & open questions (US-405) | P2 `salesOrder.customerNo`, P4 `name`, P4 `created_at` |
| Draft flow, partial completeness & suggestions (US-406) | P2 secondary flow `Customer export feed` (hop 2 at 33%, `customer_id` & `full_name` unmapped) |
| Cross-project dataset reuse, Impact & Lineage (US-702, US-703) | `Customer DB` → `crm.customer` reused in P1 and P2 (`Customer export feed`) |
| File & view dataset/node kinds | `Customer export view` (`view`), `Fulfilment SFTP` / `Customer feed CSV` (`file` / `File`) |
| One system reused across projects | BlueHarbor Web Shop in P1 and P2 |
| All four DB engines | Postgres (P1, P3, P4), SQL Server (P3), Oracle (P4); MySQL covered in discovery tests |
| API field import (US-606) | P2 and P5 payloads can be pasted as sample JSON |
