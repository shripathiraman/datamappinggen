import { useEffect, useState } from "react";
import { ArrowRightLeft, Database, FileSpreadsheet, Globe, MonitorSmartphone } from "lucide-react";
import { api, errorText } from "../api/client";
import { useAuth } from "../auth/AuthContext";

type SampleStatus = { loaded: boolean; project_count: number };

const SCENARIOS = [
  { icon: MonitorSmartphone, title: "Screen to API to database", example: "Order screen → POST /orders → orders table" },
  { icon: ArrowRightLeft, title: "App to app", example: "CRM customer → billing account" },
  { icon: Database, title: "Source to warehouse to target", example: "ERP → DWH staging → reporting mart" },
  { icon: FileSpreadsheet, title: "Database to database", example: "Legacy policy DB → new policy DB" },
  { icon: Globe, title: "API to API", example: "Partner webhook → internal events API" },
];

export function HomePage() {
  const { user, canWrite, isAdmin } = useAuth();
  const [sampleStatus, setSampleStatus] = useState<SampleStatus | null>(null);
  const [sampleBusy, setSampleBusy] = useState(false);
  const [sampleMessage, setSampleMessage] = useState("");
  useEffect(() => {
    if (isAdmin) api<SampleStatus>("/projects/sample-data").then(setSampleStatus).catch(() => setSampleStatus(null));
  }, [isAdmin]);

  async function changeSampleData(method: "POST" | "DELETE", path = "/projects/sample-data") {
    setSampleBusy(true);
    setSampleMessage("");
    try {
      const status = await api<SampleStatus>(path, { method });
      setSampleStatus(status);
      setSampleMessage(
        method === "DELETE"
          ? "Sample projects removed."
          : path.endsWith("/datamappinggen")
            ? "DataMappingGen sample project loaded."
            : "Sample projects loaded.",
      );
    } catch (error) {
      setSampleMessage(errorText(error));
    } finally {
      setSampleBusy(false);
    }
  }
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
      {isAdmin && (
        <section aria-labelledby="sample-data-h" className="card">
          <h2 id="sample-data-h">Sample data</h2>
          <p>Load five BlueHarbor Retail projects that demonstrate the mapping scenarios.</p>
          <div className="actions">
            <button type="button" className="btn btn--primary" disabled={sampleBusy || sampleStatus?.loaded} onClick={() => void changeSampleData("POST")}>
              Load sample data
            </button>
            <button
              type="button"
              className="btn btn--secondary"
              disabled={sampleBusy}
              onClick={() => void changeSampleData("POST", "/projects/sample-data/datamappinggen")}
            >
              Load DataMappingGen sample
            </button>
            <button type="button" className="btn btn--secondary" disabled={sampleBusy || !sampleStatus?.loaded} onClick={() => void changeSampleData("DELETE")}>
              Remove sample data
            </button>
          </div>
          {sampleMessage && <p role="status">{sampleMessage}</p>}
        </section>
      )}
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
