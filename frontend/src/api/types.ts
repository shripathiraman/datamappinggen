export type Role = "admin" | "editor" | "viewer";

export interface Principal {
  id: string;
  username: string;
  display_name: string;
  role: Role;
  /** US-905: signed in with a temporary password; the API refuses everything until it is replaced. */
  must_change_password: boolean;
  /** US-903: sees every project without being a member. */
  all_projects: boolean;
}

export interface AuditActor {
  id: string;
  username: string;
}

/** Someone who can be picked for a question or a project. */
export interface Person extends AuditActor {
  /** BUG-232: a Viewer account, so only ever a Viewer of a project. */
  read_only: boolean;
}

export interface AuditInfo {
  created_at: string;
  created_by: AuditActor | null;
  updated_at: string;
  updated_by: AuditActor | null;
}

export interface User {
  id: string;
  username: string;
  display_name: string;
  role: Role;
  is_active: boolean;
  /** US-903: sees every project without being a member. Admins always do. */
  all_projects: boolean;
  /** US-906: where they are a member, by name. */
  projects: { id: string; name: string; role: ProjectRole }[];
  audit: AuditInfo;
}

/** US-903: what someone may do in one project. */
export type ProjectRole = "viewer" | "editor" | "owner";

export const PROJECT_ROLES: ProjectRole[] = ["viewer", "editor", "owner"];

export const PROJECT_ROLE_HELP = "Viewers read and export. Editors also change flows, mappings and systems. Owners also manage the project and its members.";

export interface ProjectMember {
  user_id: string;
  username: string;
  display_name: string;
  is_active: boolean;
  read_only: boolean;
  role: ProjectRole;
}

export const ROLE_LABEL: Record<Role | ProjectRole, string> = {
  admin: "Admin",
  editor: "Editor",
  viewer: "Viewer",
  owner: "Owner",
};

export const ROLE_HELP: Record<Role, string> = {
  admin: "Everything, in every project, plus managing users",
  editor: "Create projects, and change those where they are Editor or Owner",
  viewer: "Browse, search, view lineage and export. No changes",
};

export type SystemKind = "application" | "database" | "dwh" | "api" | "file";

export const SYSTEM_KINDS: SystemKind[] = ["application", "database", "dwh", "api", "file"];

export const SYSTEM_KIND_LABEL: Record<SystemKind, string> = {
  application: "Application",
  database: "Database",
  dwh: "Data warehouse",
  api: "API",
  file: "File",
};

export interface System {
  id: string;
  name: string;
  kind: SystemKind;
  owner: string | null;
  description: string | null;
  /** US-903: the projects it belongs to, of those that the user can see. */
  projects: { id: string; name: string }[];
  /** BUG-234: how many more it belongs to. */
  hidden_projects: number;
  can_edit: boolean;
  audit: AuditInfo;
}

/** US-301: a group of flows for one initiative. */
export interface Project {
  id: string;
  name: string;
  description: string | null;
  flow_count: number;
  /** US-903: the project's flows, rules and systems. */
  can_edit: boolean;
  /** The project itself and its members. */
  can_manage: boolean;
  /** Null: seen as an admin or through access to all projects. */
  my_role: ProjectRole | null;
  audit: AuditInfo;
}

/** US-1901: Workspace command center types. */
export interface SampleDataStatus {
  loaded: boolean;
  project_count: number;
  blueharbor_loaded: boolean;
  self_sample_loaded: boolean;
  enabled: boolean;
}

export interface WorkspaceCounts {
  projects: number;
  non_sample_projects: number;
  flows: number;
  flows_draft: number;
  flows_done: number;
  completeness_percent: number | null;
  open_questions: number;
  drift_fields: number;
}

export interface WorkspaceRecentFlow {
  id: string;
  name: string;
  project_id: string;
  project_name: string;
  scenario: number | null;
  status: FlowStatus;
  updated_at: string;
  mapped: number;
  not_needed: number;
  total: number;
  completeness_percent: number | null;
  open_questions: number;
}

export interface WorkspaceAttentionFlow {
  flow_id: string;
  flow_name: string;
  project_id: string;
  project_name: string;
  count: number;
}

export interface WorkspaceAttentionDataset {
  dataset_id: string;
  dataset_name: string;
  system_name: string;
  count: number;
}

export interface WorkspaceScenarioFlow {
  flow_id: string;
  flow_name: string;
  project_name: string;
}

export interface WorkspaceSummary {
  counts: WorkspaceCounts;
  recent_flows: WorkspaceRecentFlow[];
  attention_open_questions: WorkspaceAttentionFlow[];
  attention_drift_datasets: WorkspaceAttentionDataset[];
  scenario_sample_flows: Record<string, WorkspaceScenarioFlow>;
  sample_data: SampleDataStatus | null;
}

/** A flow that uses a catalogue entry; returned when a delete is blocked. */
export interface FlowRef {
  id: string;
  name: string;
  project_id: string;
  project_name: string;
}

export type DatasetKind = "table" | "view" | "api_endpoint" | "ui_screen" | "file" | "message";

export const DATASET_KINDS: DatasetKind[] = ["table", "view", "api_endpoint", "ui_screen", "file", "message"];

export const DATASET_KIND_LABEL: Record<DatasetKind, string> = {
  table: "Table",
  view: "View",
  api_endpoint: "API endpoint",
  ui_screen: "UI screen",
  file: "File",
  message: "Message",
};

/** A table, view, endpoint, screen, file or message of one system (US-202). */
export interface Dataset {
  id: string;
  system_id: string;
  name: string;
  kind: DatasetKind;
  physical_name: string | null;
  description: string | null;
  can_edit: boolean;
  audit: AuditInfo;
}

/** A column, attribute, JSON property or form input of one dataset (US-203, ADR-0002). */
export interface CatalogueField {
  id: string;
  dataset_id: string;
  parent_field_id: string | null;
  name: string;
  /** Full path, e.g. `order.items[].sku`; equals the name for top-level fields. */
  path: string;
  is_array: boolean;
  data_type: string;
  length: number | null;
  precision: number | null;
  scale: number | null;
  nullable: boolean;
  is_key: boolean;
  /** US-2201: holds personal or sensitive data (PII). */
  sensitive: boolean;
  /** US-2207: the name business people use. */
  business_name: string | null;
  description: string | null;
  example: string | null;
  /** US-2202: the values or codes the field may hold, as free text. */
  allowed_values: string | null;
  missing_in_source?: boolean;
  audit: AuditInfo;
}

/** A mapping that uses a field; returned when a delete is blocked. */
export interface MappingRef {
  id: string;
  flow: FlowRef;
  target_path: string;
}

/** A child record named in a blocked delete (a system's datasets, a dataset's fields). */
export interface NamedRef {
  id: string;
  name: string;
}

/** A node (UI, API, DB or file step) of a flow. */
export interface NodeRef {
  id: string;
  name: string;
}

/** US-205: how a mapping uses a catalogue field. `lookup`: its reusable lookup reads it (US-1702). */
export type UsageSide = "source" | "target" | "lookup";

export const USAGE_SIDE_LABEL: Record<UsageSide, string> = { source: "Source", target: "Target", lookup: "Lookup" };

/** US-205: one mapping that uses a catalogue field. */
export interface FieldUsage {
  mapping_id: string;
  flow: FlowRef;
  source_node: NodeRef;
  target_node: NodeRef;
  side: UsageSide;
  field_id: string;
  field_path: string;
}

/** Where a field or dataset is used, and how much more in projects the user can't see (BUG-234). */
export interface Usage {
  usages: FieldUsage[];
  hidden_mappings: number;
  hidden_flows: number;
}

export type SearchEntity = "system" | "dataset" | "field";

/** US-206: one system, dataset or field that matches a catalogue filter, with its full path. */
export interface SearchHit {
  entity: SearchEntity;
  id: string;
  name: string;
  system_id: string;
  system_name: string;
  system_kind: SystemKind;
  dataset_id: string | null;
  dataset_name: string | null;
  dataset_kind: DatasetKind | null;
  /** Fields only. */
  path: string | null;
  data_type: string | null;
  description: string | null;
  /** Fields only (US-2207). */
  business_name: string | null;
  /** Fields only (US-2201): holds personal or sensitive data. */
  sensitive: boolean;
}

export interface SearchResult {
  hits: SearchHit[];
  /** More hits exist than were returned; narrow the filter. */
  truncated: boolean;
}

/** US-207: field node in the catalogue tree payload. */
export interface TreeField {
  id: string;
  dataset_id: string;
  parent_field_id: string | null;
  name: string;
  path: string;
  is_array: boolean;
  data_type: string;
  length: number | null;
  precision: number | null;
  scale: number | null;
  nullable: boolean;
  is_key: boolean;
  sensitive: boolean;
  /** US-2207: the name business people use. */
  business_name: string | null;
  description: string | null;
  example: string | null;
  missing_in_source: boolean;
  matched: boolean;
}

/** US-207: dataset node in the catalogue tree payload. */
export interface TreeDataset {
  id: string;
  system_id: string;
  name: string;
  kind: DatasetKind;
  physical_name: string | null;
  description: string | null;
  matched: boolean;
  field_count: number;
  fields: TreeField[];
}

/** US-207: system root node in the catalogue tree payload. */
export interface TreeSystem {
  id: string;
  name: string;
  kind: SystemKind;
  owner: string | null;
  description: string | null;
  matched: boolean;
  dataset_count: number;
  field_count: number;
  datasets: TreeDataset[];
}

export interface CatalogueTreeResult {
  systems: TreeSystem[];
  filtered: boolean;
}

/** US-302: what a step of a flow is. */
export type NodeType = "UI" | "API" | "DB" | "File";
export type FlowStatus = "draft" | "done";

export const FLOW_STATUS_LABEL: Record<FlowStatus, string> = {
  draft: "Draft",
  done: "Done",
};

/** A scenario template: the node chain a new flow starts with. */
export interface FlowTemplate {
  scenario: number;
  name: string;
  node_types: NodeType[];
}

export const NODE_TYPES: NodeType[] = ["UI", "API", "DB", "File"];

/** The catalogue dataset a node is linked to, with its system. */
export interface NodeDataset {
  id: string;
  name: string;
  kind: DatasetKind;
  system_id: string;
  system_name: string;
}

export interface FlowNode {
  id: string;
  position: number;
  node_type: NodeType;
  dataset_id: string | null;
  dataset: NodeDataset | null;
  label: string | null;
}

/** US-303: a node change that would delete mappings comes back as 409 with this detail. */
export interface MappingDropDetail {
  message: string;
  mapping_count: number;
  mappings: MappingRef[];
  /** US-2203: hops whose filter and join notes go too. */
  note_count: number;
  /** What `?confirm=` must be: mappings plus notes. */
  confirm_count: number;
}

export interface FlowSummary {
  id: string;
  project_id: string;
  name: string;
  /** 1-5 = scenario template; null = blank. */
  scenario: number | null;
  description: string | null;
  status: FlowStatus;
  node_count: number;
  audit: AuditInfo;
}

/** US-304/403: completeness of one hop (node N → node N+1), over leaf target fields. */
export interface FlowHop {
  source_node_id: string;
  target_node_id: string;
  /** Target fields with a mapping. */
  mapped: number;
  /** US-403: target fields marked "not needed". */
  not_needed: number;
  /** Fields of the target node's dataset; null while that node has no dataset. */
  total: number | null;
  /** US-403: (mapped + not_needed) / total, whole percent rounded down; null while total is null or 0. */
  percent: number | null;
  /** US-2203: which rows the hop moves, and how its tables are joined. */
  filter: string | null;
  join: string | null;
}

export interface FlowEdge {
  id: string;
  source_node_id: string;
  target_node_id: string;
  edge_label: string | null;
  condition_expr: string | null;
}

export interface Flow extends FlowSummary {
  project_name: string;
  /** US-903 */
  can_edit: boolean;
  my_role: ProjectRole | null;
  nodes: FlowNode[];
  /** US-1601: true once the flow uses explicit edges; its hops are then exactly `edges`. */
  branching: boolean;
  edges: FlowEdge[];
  /** One per directed hop (explicit edges or linear chain). */
  hops: FlowHop[];
}

export interface SearchGroup<T> {
  items: T[];
  truncated: boolean;
}

export interface SystemSearchHit {
  id: string;
  name: string;
  kind: SystemKind;
  description: string | null;
}

export interface DatasetSearchHit {
  id: string;
  name: string;
  kind: DatasetKind;
  physical_name: string | null;
  system_id: string;
  system_name: string;
  description: string | null;
}

export interface FieldSearchHit {
  id: string;
  name: string;
  path: string;
  data_type: string;
  dataset_id: string;
  dataset_name: string;
  system_id: string;
  system_name: string;
  business_name: string | null;
  description: string | null;
}

export interface FlowSearchHit {
  id: string;
  name: string;
  status: FlowStatus;
  project_id: string;
  project_name: string;
  description: string | null;
}

/** US-2205: one matching text on a mapping row, or on a whole hop when `mapping_id` is null. */
export interface MappingSearchHit {
  id: string;
  kind: "rule" | "note" | "question" | "filter" | "join";
  snippet: string;
  project_name: string;
  flow_id: string;
  flow_name: string;
  source_node_id: string;
  source_name: string;
  target_node_id: string;
  target_name: string;
  mapping_id: string | null;
  target_path: string | null;
}

export interface GlobalSearchResult {
  systems: SearchGroup<SystemSearchHit>;
  datasets: SearchGroup<DatasetSearchHit>;
  fields: SearchGroup<FieldSearchHit>;
  flows: SearchGroup<FlowSearchHit>;
  mappings: SearchGroup<MappingSearchHit>;
}

export interface LineageFieldRef {
  id: string;
  name: string;
  path: string;
  data_type: string;
  sensitive: boolean;
  missing_in_source: boolean;
  dataset_id: string;
  dataset_name: string;
  dataset_kind: DatasetKind;
  system_id: string;
  system_name: string;
}

export interface LineageHopEdge {
  hop: number;
  mapping_id: string;
  flow: FlowRef;
  source_node: NodeRef;
  target_node: NodeRef;
  source_field: LineageFieldRef;
  target_field: LineageFieldRef;
  transform_type: string;
  rule: string | null;
  is_cycle: boolean;
}

export interface LineageDataset {
  id: string;
  name: string;
  kind: DatasetKind;
  system_id: string;
  system_name: string;
  /** All flows that use it, also those outside the picture. */
  flows: FlowRef[];
  /** US-2310: the chosen depth hides steps that go on from here. */
  has_more: boolean;
}

/** A hop between two datasets, with or without mappings. Counts as in FlowHop. */
export interface LineageHop {
  flow: FlowRef;
  source_node: NodeRef;
  target_node: NodeRef;
  source_dataset_id: string;
  target_dataset_id: string;
  mapped: number;
  not_needed: number;
  total: number;
  percent: number | null;
}

/** A lineage: its datasets, the hops between them, and the mapping steps from column to column. */
export interface LineageSteps {
  datasets: LineageDataset[];
  hops: LineageHop[];
  upstream: LineageHopEdge[];
  downstream: LineageHopEdge[];
  has_cycles: boolean;
}

export interface FieldLineage extends LineageSteps {
  field: LineageFieldRef;
}

/** US-2307: how the datasets of all flows, a project or a flow connect. All steps are in `upstream`. */
export interface LineageGraph extends LineageSteps {
  truncated: boolean;
}

/** US-2301: lineage of all fields of a dataset. */
export interface DatasetLineage extends LineageSteps {
  dataset: { id: string; name: string; system_id: string; system_name: string };
  /** Only the nearest steps are in the answer. */
  truncated: boolean;
}

export interface ImpactRow {
  mapping_id: string;
  project_id: string;
  project_name: string;
  flow_id: string;
  flow_name: string;
  source_node: NodeRef;
  target_node: NodeRef;
  side: UsageSide;
  field_id: string;
  field_path: string;
  dataset_id: string;
  source_paths: string[];
  target_path: string;
  transform_type: string;
  rule: string | null;
  note: string | null;
  open_question: boolean;
  /** 1: uses the changed field itself; 2 and up: reads what the step before writes. */
  step: number;
}

export interface ImpactReport {
  subject_kind: "field" | "dataset" | "flow";
  subject_id: string;
  subject_name: string;
  system_id: string | null;
  system_name: string | null;
  dataset_id: string | null;
  dataset_name: string | null;
  project_id: string | null;
  project_name: string | null;
  project_count: number;
  flow_count: number;
  mapping_count: number;
  rows: ImpactRow[];
  /** The path has more steps than the report lists. */
  truncated: boolean;
}

export type ConnectionEngine = "postgres" | "mysql" | "sqlserver" | "oracle";

export const CONNECTION_ENGINE_LABEL: Record<ConnectionEngine, string> = {
  postgres: "PostgreSQL",
  mysql: "MySQL",
  sqlserver: "SQL Server",
  oracle: "Oracle",
};

/** Saved database connection for schema discovery (US-601, ADR-0003). */
export interface DbConnection {
  id: string;
  system_id: string;
  name: string;
  engine: ConnectionEngine;
  host: string;
  port: number;
  database: string;
  username: string;
  save_password: boolean;
  has_password: boolean;
  audit: AuditInfo;
}
