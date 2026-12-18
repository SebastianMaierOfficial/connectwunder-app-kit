CREATE TABLE cw_bridge_devices (
  device TEXT PRIMARY KEY, scope TEXT NOT NULL, owner TEXT NOT NULL, keyhash TEXT NOT NULL UNIQUE,
  active INTEGER NOT NULL CHECK(active IN (0,1))
);
CREATE TABLE cw_bridge_jobs (
  id TEXT PRIMARY KEY, device TEXT NOT NULL REFERENCES cw_bridge_devices(device),
  request TEXT NOT NULL, url TEXT NOT NULL, state TEXT NOT NULL, expires INTEGER NOT NULL,
  lease TEXT, result TEXT, digest TEXT, UNIQUE(device,request)
);
CREATE INDEX cw_bridge_claim ON cw_bridge_jobs(device,state,expires,id);
CREATE INDEX cw_bridge_expiry ON cw_bridge_jobs(expires);
