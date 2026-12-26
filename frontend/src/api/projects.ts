import { api } from "./client";
import type { Project } from "./types";

/** US-903: the projects where the user may add flows, systems and import profiles. */
export const editableProjects = () => api<Project[]>("/projects").then((list) => list.filter((p) => p.can_edit));
