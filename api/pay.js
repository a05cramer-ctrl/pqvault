// POST /api/pay {job_id, payer} : the unsigned Solana transaction that pays a withdrawal's quote
import { handler } from "./_lib.js";
import { payCore } from "./_pay.js";
export default handler(payCore, { methods: ["POST"] });
