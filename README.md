# Eureka！

一本每天的贴纸册：做完一件事，得到一张贴纸。手机打开后「添加到主屏幕」即可使用。

线上跑的是 `web` 分支；`main` 是旧的灵感记事本。

- **今天**：每天的几件事，点一下就打卡，当场得到一张树贴纸。时间只是提醒点，当天任何时候做完都算，凌晨 4 点前算前一天。下面写一句小胜利、选心情。
- **进度**：想成为的我、一周一座小岛、全年日格、每件事的次数、贴纸册。点任何一天都能看那天的记录，也能补记。漏掉的天不清零。
- **记录**：随手记的念头、专注计时、计划、前几天的小胜利。
- **设置**（进度页右上角）：加、改、停用每天的事，登录同步，提醒，备份和导出 Markdown。
- **停一下**：iPhone 快捷指令在打开 TikTok、Threads、小红书前先跳到这里。设置见 `deploy/SHORTCUTS.md`。
- **同步和提醒**：单人密码登录后手机和电脑自动合并；到点还没做才推送一次，晚上 22:30 再汇总一次。

页面是不用构建的 HTML、CSS 和 JS。打开时直接用手机里存好的那份，不等网络；改了任何文件，服务器会自动给出新版本号，不用手动改 `sw.js`。图标和启动图用 `python3 tools/make_icons.py` 重画。

本地运行：

```bash
python3 -m venv .venv && .venv/bin/pip install -r server/requirements.txt
EUREKA_PASSWORD=test EUREKA_SECRET=$(python3 -c "import secrets;print(secrets.token_urlsafe(48))") \
  .venv/bin/uvicorn server.app:app --port 8766
```

测试：`node tests/merge.test.js`、`node tests/sw.test.js`、`node tests/sync.sim.test.js`（随机模拟几台设备同步，约 10 秒）和 `pytest tests/`。部署见 `deploy/DEPLOY.md`。
