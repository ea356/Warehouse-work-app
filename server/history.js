const PAGE_SIZE = 50;

// 変更と同じトランザクションで呼び、片方だけが保存されることを防ぐ
// entries: [{ action, target, changes }]
export async function recordHistory(client, actor, entries) {
  await client.query(
    `INSERT INTO history (user_id, user_name, action, target, changes)
     SELECT $1, $2, e.value->>'action', e.value->>'target', e.value->'changes'
     FROM jsonb_array_elements($3::jsonb) WITH ORDINALITY AS e (value, n)
     ORDER BY e.n`,
    [actor.id, actor.name, JSON.stringify(entries)],
  );
}

export function diff(before, after, fields) {
  return Object.fromEntries(fields
    .filter((field) => before?.[field] !== after[field])
    .map((field) => [field, [before?.[field] ?? null, after[field]]]));
}

export async function listHistory(pool, page) {
  const { rows } = await pool.query(
    `SELECT created_at AS "createdAt", user_name AS "userName", action, target, changes
     FROM history ORDER BY id DESC LIMIT $1 OFFSET $2`,
    [PAGE_SIZE, (page - 1) * PAGE_SIZE],
  );
  const { rows: [{ total }] } = await pool.query('SELECT count(*)::int AS total FROM history');
  return { history: rows, total, page, pageSize: PAGE_SIZE };
}
