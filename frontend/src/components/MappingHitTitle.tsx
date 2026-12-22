import type { MappingSearchHit } from "../api/types";

/** US-2205: where a mapping hit is: project, flow, hop and, for one row, its target field. */
export function MappingHitTitle({ hit }: { hit: MappingSearchHit }) {
  return (
    <>
      {hit.project_name} › {hit.flow_name} › {hit.source_name} → {hit.target_name}
      {hit.target_path && (
        <>
          {" › "}
          <code>{hit.target_path}</code>
        </>
      )}
    </>
  );
}
