// Puts faces together (lib/groups.ts) on a thread the service starts: with
// tens of thousands it takes seconds. It is built beside the service.
import { groupFaces, type GroupedFace, type Known } from "./lib/groups";
import { serveJobs } from "./lib/thread";

export interface GroupJob {
    faces: GroupedFace[];
    known: Known[];
}

serveJobs(async ({ faces, known }: GroupJob) => groupFaces(faces, known));
