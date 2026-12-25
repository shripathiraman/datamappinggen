import { BrowserRouter, Navigate, Route, Routes } from "react-router";
import { AuthProvider } from "./auth/AuthContext";
import { RequireAdmin, RequireAuth } from "./auth/guards";
import { AppShell } from "./components/AppShell";
import { AccountPage } from "./pages/AccountPage";
import { CataloguePage } from "./pages/CataloguePage";
import { DatasetDetailPage } from "./pages/DatasetDetailPage";
import { LineagePage } from "./pages/LineagePage";
import { FlowPage } from "./pages/FlowPage";
import { ForbiddenPage } from "./pages/ForbiddenPage";
import { HomePage } from "./pages/HomePage";
import { ImpactPage } from "./pages/ImpactPage";
import { ImpactReportPage } from "./pages/ImpactReportPage";
import { ImportPage } from "./pages/ImportPage";
import { LoginPage } from "./pages/LoginPage";
import { ProjectDetailPage } from "./pages/ProjectDetailPage";
import { ProjectsPage } from "./pages/ProjectsPage";
import { QuestionsPage } from "./pages/QuestionsPage";
import { SearchPage } from "./pages/SearchPage";
import { SystemDetailPage } from "./pages/SystemDetailPage";
import { SystemsPage } from "./pages/SystemsPage";
import { UsersPage } from "./pages/UsersPage";

export function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route
            element={
              <RequireAuth>
                <AppShell />
              </RequireAuth>
            }
          >
            <Route index element={<HomePage />} />
            <Route path="account" element={<AccountPage />} />
            <Route path="projects" element={<ProjectsPage />} />
            <Route path="projects/:projectId" element={<ProjectDetailPage />} />
            <Route path="flows/:flowId" element={<FlowPage />} />
            <Route path="flows/:flowId/impact" element={<ImpactReportPage kind="flow" />} />
            <Route path="catalogue" element={<CataloguePage />} />
            <Route path="systems" element={<SystemsPage />} />
            <Route path="systems/:systemId" element={<SystemDetailPage />} />
            <Route path="datasets/:datasetId" element={<DatasetDetailPage />} />
            <Route path="lineage" element={<LineagePage />} />
            <Route path="datasets/:datasetId/lineage" element={<LineagePage />} />
            <Route path="datasets/:datasetId/impact" element={<ImpactReportPage kind="dataset" />} />
            <Route path="fields/:fieldId/lineage" element={<LineagePage />} />
            <Route path="fields/:fieldId/impact" element={<ImpactReportPage kind="field" />} />
            <Route path="import" element={<ImportPage />} />
            <Route path="impact" element={<ImpactPage />} />
            <Route path="questions" element={<QuestionsPage />} />
            <Route path="search" element={<SearchPage />} />
            <Route
              path="users"
              element={
                <RequireAdmin>
                  <UsersPage />
                </RequireAdmin>
              }
            />
            <Route path="forbidden" element={<ForbiddenPage />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}
