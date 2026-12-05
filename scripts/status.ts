/** Read-only aggregate operational counts, without exposing accounts or conversation content. */
import { Pool } from "pg";
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL_required");
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
try {
  const result = await pool.query(`WITH calls AS (
 SELECT data FROM tavus_connector_records WHERE collection='calls'
 ), completed AS (SELECT data FROM calls WHERE data ? 'activeAt'), owners AS (
 SELECT data->>'bindingId' AS owner,count(*) AS calls FROM completed GROUP BY 1)
 SELECT (SELECT count(*) FROM calls) AS attempted_calls,
 (SELECT count(*) FROM calls WHERE data->>'terminal'='false') AS unresolved_calls,
 (SELECT count(*) FROM completed) AS connected_calls,
 (SELECT count(*) FROM owners) AS first_callers,
 (SELECT count(*) FROM owners WHERE calls>1) AS repeat_callers,
 (SELECT coalesce(sum(greatest(0,(data->>'endedAt')::numeric-(data->>'activeAt')::numeric))/60000,0) FROM completed WHERE data ? 'endedAt') AS connected_minutes`);
  process.stdout.write(JSON.stringify(result.rows[0]) + "\n");
} finally {
  await pool.end();
}
