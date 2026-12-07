// POST /api/jobs {bundle, mint} : open a withdrawal (public work packets + how it will be paid)
import { handler, jobsCore } from "./_lib.js";
export default handler(jobsCore, { methods: ["POST"] });
