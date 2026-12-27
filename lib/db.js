import { neon } from "@neondatabase/serverless";

// The database connection comes only from the DATABASE_URL environment
// variable that Vercel injects when Neon is connected to the project.
// No connection string or secret is ever stored in this repo.
let sqlClient = null;

export function getDb(env = process.env) {
  const url = env.DATABASE_URL;
  if (!url) {
    const err = new Error("DATABASE_URL is not set. Connect Neon to this Vercel project (Storage tab) and redeploy.");
    err.code = "missing_database_url";
    throw err;
  }
  if (!sqlClient) sqlClient = neon(url);
  return {
    async query(text, params = []) {
      const rows = await sqlClient.query(text, params);
      return rows;
    },
  };
}
