// GET  /api/job/:id[?bundle=1]        a withdrawal's state, solutions and spend
// POST /api/job/:id {op:"pay"|"sign"} record the Solana payment signature / the signed spend
import { handler, jobCore } from "../_lib.js";
export default handler(jobCore, { methods: ["GET", "POST"] });
