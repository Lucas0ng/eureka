# Eureka！灵感记事本

冒出念头先记下，再回到手头的事。手机打开后「添加到主屏幕」即可使用。

## web 分支：每日仪式版

在原来的灵感记事本上加了：

- **今天**：四个每日仪式（开口说英语、英语 · Echo、多邻国韩语、冥想），时间只是提醒点，当天任何时候做完都算，太晚了做最小版本也算。
- **停一下**：iPhone 快捷指令在打开 TikTok、Threads、小红书前先跳到这里，可以去做一件仪式、关掉（种树 +5 分）或就刷 10 分钟。设置见 `deploy/SHORTCUTS.md`。
- **进步**：愿景卡、每条仪式的 66 天路径、这周和上周想刷手机的次数、一年热力图、「今天有点难」的次数、科学依据卡片。漏掉的天不清零。
- **记录**：每天一句小胜利和心情、随手记的念头（原来的灵感记事本）、计划清单、上周小结、导出 Markdown。
- **同步和提醒**：单人密码登录后手机和电脑自动合并；到点还没做才推送一次，晚上 22:30 再汇总一次。

本地运行：

```bash
python3 -m venv .venv && .venv/bin/pip install -r server/requirements.txt
EUREKA_PASSWORD=test EUREKA_SECRET=$(python3 -c "import secrets;print(secrets.token_urlsafe(48))") \
  .venv/bin/uvicorn server.app:app --port 8766
```

测试：`node tests/merge.test.js` 和 `pytest tests/`。部署见 `deploy/DEPLOY.md`。
