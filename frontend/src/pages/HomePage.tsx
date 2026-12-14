import { ArrowRightLeft, Database, FileSpreadsheet, Globe, MonitorSmartphone } from "lucide-react";
import { useAuth } from "../auth/AuthContext";

const SCENARIOS = [
  { icon: MonitorSmartphone, title: "Screen to API to database", example: "Order screen → POST /orders → orders table" },
  { icon: ArrowRightLeft, title: "App to app", example: "CRM customer → billing account" },
  { icon: Database, title: "Source to warehouse to target", example: "ERP → DWH staging → reporting mart" },
  { icon: FileSpreadsheet, title: "Database to database", example: "Legacy policy DB → new policy DB" },
  { icon: Globe, title: "API to API", example: "Partner webhook → internal events API" },
];

export function HomePage() {
  const { user, canWrite } = useAuth();
  return (
    <div className="page">
      <header className="page__head">
        <h1>Welcome, {user?.display_name}</h1>
        <p className="page__lede">
          {canWrite
            ? "Add a project for each initiative under Projects, and the systems your flows touch under Systems. Flows and mappings arrive in the next releases."
            : "You have read-only access. Once projects are added you'll be able to browse, search, view lineage and export them."}
        </p>
      </header>
      <section aria-labelledby="scenarios-h" className="scenarios">
        <h2 id="scenarios-h">What you'll be able to map</h2>
        <ul>
          {SCENARIOS.map(({ icon: Icon, title, example }) => (
            <li key={title}>
              <Icon aria-hidden size={20} />
              <div>
                <strong>{title}</strong>
                <span className="mono-sm">{example}</span>
              </div>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
