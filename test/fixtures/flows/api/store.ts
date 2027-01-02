export async function lookup(id: number) {
  try {
    return await db.query("SELECT id FROM orders WHERE id = $1 AND state = 'privateValue'", [id]);
  } catch (err) {
    throw new Error("lookup failed", { cause: err });
  }
}
