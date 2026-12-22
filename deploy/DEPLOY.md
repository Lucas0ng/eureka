# 把 Eureka 部署到 eureka.lucasai.cn

和 Echo 用同一台新加坡服务器、同一种接法。整套大约 20 分钟。
**不碰 sing-box 和机位（jiwei）**；改 `haproxy.cfg` 前先备份。

> 服务器 2026-12-28 到期，记得先续费，不然网站会跟着停。

## 0. 先确认这台机器现在的样子

```bash
ssh root@<服务器>
systemctl is-active haproxy caddy echo-cloud
grep -n "echo.lucasai.cn" /etc/haproxy/haproxy.cfg
grep -n "import" /etc/caddy/main.caddy
```

记下 `haproxy.cfg` 里 echo 那一行的样子，第 3 步照着加。

## 1. 域名解析

阿里云 → 云解析 DNS → `lucasai.cn` → 添加记录：

| 记录类型 | 主机记录 | 记录值 |
|---|---|---|
| A | eureka | 和 `echo` 那条 A 记录一样的 IP（应该是 47.237.185.114） |

几分钟后在电脑上检查：`ping eureka.lucasai.cn` 能看到那个 IP 就行。

## 2. 放代码、装依赖、写配置

```bash
cd /opt
git clone -b web https://github.com/Lucas0ng/eureka.git eureka
cd /opt/eureka
python3 -m venv .venv
.venv/bin/pip install -r server/requirements.txt

mkdir -p /etc/eureka
cp deploy/eureka.env.example /etc/eureka/eureka.env
chmod 600 /etc/eureka/eureka.env
python3 -c "import secrets;print(secrets.token_urlsafe(48))"   # 复制输出
nano /etc/eureka/eureka.env   # 填 EUREKA_PASSWORD（你的登录密码）和 EUREKA_SECRET（上面那串）
```

先手动跑一下，确认能起来：

```bash
set -a; . /etc/eureka/eureka.env; set +a
.venv/bin/uvicorn server.app:app --host 127.0.0.1 --port 8766 &
curl -s -H "Host: eureka.lucasai.cn" http://127.0.0.1:8766/api/health   # 应该是 {"ok":true}
kill %1
```

## 3. HAProxy：只加一条按域名分流的规则

```bash
cp /etc/haproxy/haproxy.cfg /etc/haproxy/haproxy.cfg.bak-$(date +%Y%m%d-%H%M)
nano /etc/haproxy/haproxy.cfg
```

找到把 `echo.lucasai.cn` 转给 Caddy（127.0.0.1:8443）的那一行，**照抄一行，只把域名换成 `eureka.lucasai.cn`**，后端用同一个。
常见写法是下面两种之一，按你文件里的样子来：

```
use_backend <和echo同一个backend> if { req.ssl_sni -i eureka.lucasai.cn }
```
或者 echo 是写在一个 acl 里，那就在那个 acl 后面加上 `eureka.lucasai.cn`。

其他行（sing-box、机位的）一行都不动。然后：

```bash
haproxy -c -f /etc/haproxy/haproxy.cfg && systemctl reload haproxy
```

检查不通过就别 reload，用备份恢复：`cp /etc/haproxy/haproxy.cfg.bak-<时间> /etc/haproxy/haproxy.cfg`。

## 4. Caddy：加一个站点文件

```bash
cp /opt/eureka/deploy/eureka.caddy /etc/caddy/eureka.caddy
nano /etc/caddy/main.caddy     # 在 import echo.caddy 那行下面加：import /etc/caddy/eureka.caddy
caddy validate --config /etc/caddy/main.caddy --adapter caddyfile && systemctl reload caddy
```

`/etc/caddy/Caddyfile` 归机位，不要改。

## 5. 开机自启

```bash
cp /opt/eureka/deploy/eureka.service /etc/systemd/system/eureka.service
systemctl daemon-reload
systemctl enable --now eureka
systemctl status eureka --no-pager
```

## 6. 检查

- [ ] `curl -s https://eureka.lucasai.cn/api/health` 返回 `{"ok":true}`
- [ ] `https://echo.lucasai.cn` 还能正常打开（确认没碰坏 Echo）
- [ ] 机位和 sing-box 照常（`systemctl is-active sing-box` 等）
- [ ] iPhone Safari 打开 eureka.lucasai.cn → 分享 → 添加到主屏幕
- [ ] 从主屏幕打开 → 进度页右上角的设置 → 输入密码登录
- [ ] 设置里点「打开提醒」，允许通知，收到一条测试提醒
- [ ] 旧 eureka 的备份：设置 →「恢复备份」

## 以后更新

```bash
cd /opt/eureka && git pull && .venv/bin/pip install -r server/requirements.txt && systemctl restart eureka
```

数据在 `/opt/eureka/data/`，备份或搬家时整个文件夹一起拷：里面除了记录，还有发提醒用的密钥。

## 出问题时

- 打不开：`journalctl -u eureka -n 50 --no-pager`、`journalctl -u caddy -n 50 --no-pager`
- 证书没签下来：多半是解析还没生效，等几分钟再 `systemctl reload caddy`
- 想整个撤掉：`systemctl disable --now eureka`，删掉 main.caddy 里那行 import 和 haproxy.cfg 里那一行，再 reload 两个服务。
