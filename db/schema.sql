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
  status        text NOT NULL DEFAULT '受注済'
                CHECK (status IN ('受注済', '出荷作業中', '配送中', '配送済')),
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
  status     text NOT NULL DEFAULT '未着手' CHECK (status IN ('未着手', '作業中', '完了')),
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
