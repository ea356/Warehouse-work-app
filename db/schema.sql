-- 何度実行しても、既存のデータは変わらない

CREATE TABLE IF NOT EXISTS users (
  id            integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name          text NOT NULL CHECK (name <> ''),
  email         text NOT NULL CHECK (email = lower(email)),
  password_hash text NOT NULL,
  role          text NOT NULL DEFAULT 'worker' CHECK (role IN ('admin', 'worker')),
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'suspended')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (email)
);

CREATE TABLE IF NOT EXISTS products (
  product_code   text PRIMARY KEY CHECK (product_code ~ '^[A-Z][0-9]{3}$'),
  name           text NOT NULL CHECK (name <> ''),
  unit_price     integer NOT NULL CHECK (unit_price >= 0),
  stock_quantity integer NOT NULL CHECK (stock_quantity >= 0),
  shelf_code     text NOT NULL CHECK (shelf_code <> '')
);

-- 注文番号の続き番号
CREATE SEQUENCE IF NOT EXISTS order_number_seq;

CREATE TABLE IF NOT EXISTS orders (
  id            integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_number  text NOT NULL UNIQUE CHECK (order_number ~ '^ORD-[0-9]{6}$'),
  ship_date     date NOT NULL,
  customer_name text NOT NULL CHECK (customer_name <> ''),
  product_code  text NOT NULL REFERENCES products (product_code),
  product_name  text NOT NULL,
  quantity      integer NOT NULL CHECK (quantity >= 1),
  prefecture    text NOT NULL,
  -- 受注済(ordered) / 出荷作業中(picking) / 配送中(in_transit) / 配送済(delivered)
  status        text NOT NULL DEFAULT 'ordered'
                CHECK (status IN ('ordered', 'picking', 'in_transit', 'delivered')),
  unit_price    integer NOT NULL CHECK (unit_price >= 0),
  amount        bigint GENERATED ALWAYS AS (quantity::bigint * unit_price) STORED,
  version       integer NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS orders_ship_date_status_idx ON orders (ship_date, status);

CREATE TABLE IF NOT EXISTS work_lists (
  id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ship_date  date NOT NULL,
  -- 未着手(not_started) / 作業中(in_progress) / 完了(completed)
  status     text NOT NULL DEFAULT 'not_started' CHECK (status IN ('not_started', 'in_progress', 'completed')),
  created_by integer REFERENCES users (id), -- 初期取込で作ったリストは空
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS work_list_items (
  id           integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  work_list_id integer NOT NULL REFERENCES work_lists (id),
  order_id     integer NOT NULL UNIQUE REFERENCES orders (id),
  completed_by integer REFERENCES users (id),
  completed_at timestamptz,
  CHECK ((completed_by IS NULL) = (completed_at IS NULL))
);
CREATE INDEX IF NOT EXISTS work_list_items_list_idx ON work_list_items (work_list_id);

-- ログイン状態(connect-pg-simple が使う形式)
CREATE TABLE IF NOT EXISTS session (
  sid    varchar NOT NULL PRIMARY KEY,
  sess   json NOT NULL,
  expire timestamp(6) NOT NULL
);
CREATE INDEX IF NOT EXISTS session_expire_idx ON session (expire);

-- ログイン試行の回数。メールアドレスそのものは保存しない
CREATE TABLE IF NOT EXISTS login_attempts (
  email_hash   text PRIMARY KEY,
  count        integer NOT NULL,
  window_start timestamptz NOT NULL
);

-- 段階4: 削除データの復元、変更履歴
ALTER SEQUENCE order_number_seq MAXVALUE 999999;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

CREATE TABLE IF NOT EXISTS history (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  user_id    integer NOT NULL REFERENCES users (id),
  user_name  text NOT NULL, -- 操作した時点の氏名
  action     text NOT NULL,
  target     text NOT NULL, -- 注文番号、またはアカウントの氏名
  changes    jsonb NOT NULL -- { 項目: [変更前, 変更後] }
);

-- 段階5: ステータスの値を、日本語から英語に揃える(2026-12-25)。
-- 段階4までに作ったDBのデータを移す。移した後に何度実行しても、何も変わらない
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
UPDATE orders SET status = CASE status
  WHEN '受注済' THEN 'ordered' WHEN '出荷作業中' THEN 'picking'
  WHEN '配送中' THEN 'in_transit' WHEN '配送済' THEN 'delivered' END
WHERE status IN ('受注済', '出荷作業中', '配送中', '配送済');
ALTER TABLE orders ALTER COLUMN status SET DEFAULT 'ordered';
ALTER TABLE orders ADD CONSTRAINT orders_status_check
  CHECK (status IN ('ordered', 'picking', 'in_transit', 'delivered'));

ALTER TABLE work_lists DROP CONSTRAINT IF EXISTS work_lists_status_check;
UPDATE work_lists SET status = CASE status
  WHEN '未着手' THEN 'not_started' WHEN '作業中' THEN 'in_progress' WHEN '完了' THEN 'completed' END
WHERE status IN ('未着手', '作業中', '完了');
ALTER TABLE work_lists ALTER COLUMN status SET DEFAULT 'not_started';
ALTER TABLE work_lists ADD CONSTRAINT work_lists_status_check
  CHECK (status IN ('not_started', 'in_progress', 'completed'));

-- 変更履歴に残っている出荷データのステータス(例: ["受注済", "出荷作業中"])も、同じ値に置き換える
WITH labels (label, code) AS (
  VALUES ('受注済', 'ordered'), ('出荷作業中', 'picking'), ('配送中', 'in_transit'), ('配送済', 'delivered')
)
UPDATE history h SET changes = jsonb_set(h.changes, '{status}', (
  SELECT jsonb_agg(COALESCE(to_jsonb(labels.code), e.value) ORDER BY e.n)
  FROM jsonb_array_elements(h.changes->'status') WITH ORDINALITY AS e (value, n)
  LEFT JOIN labels ON to_jsonb(labels.label) = e.value
))
WHERE h.action LIKE 'order.%' AND jsonb_typeof(h.changes->'status') = 'array'
  AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(h.changes->'status') AS e (value)
    JOIN labels ON to_jsonb(labels.label) = e.value
  );
