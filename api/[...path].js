import { dispatch } from "../lib/app.js";

// One catch-all function serves every /api/* route (Hobby plan limit:
// 12 Serverless Functions per deployment).
export default dispatch;
