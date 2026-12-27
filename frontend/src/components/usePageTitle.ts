import { useEffect } from "react";

const APP = "DataMappingGen";

/** Names the browser tab after the page (WCAG 2.4.2). Leave the name out while it is still loading. */
export function usePageTitle(name?: string) {
  useEffect(() => {
    document.title = name ? `${name} · ${APP}` : APP;
  }, [name]);
}
