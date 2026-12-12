// Where the repository is, kept here rather than imported from testkit/crane,
// which needs a test suite's preload.
import * as path from "node:path";

export const REPO_DIR = path.resolve(import.meta.dir, "../../..");
