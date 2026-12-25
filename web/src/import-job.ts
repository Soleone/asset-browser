import type { ImportFeed } from "@/server-events";

export type { ImportFeed };
export { useImportFeed, useImportJob, useImportSummary } from "@/server-events";

export const importing = ({ job }: ImportFeed) =>
  job?.state === "running" || job?.state === "stopping";
