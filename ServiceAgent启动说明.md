# ServiceAgent 一键启动

## 立即运行

在终端执行：

```powershell
F:\Desktop\CreateTask\service-agent.cmd
```

首次运行会自动：

- 使用 Python 3.11 创建 `.venv`
- 安装 `requirements.txt`
- 从 `.env.example` 创建 `.env`
- 生成安全的随机 `SERVICEAGENT_SECRET`
- 生成首次管理员密码并显示在终端
- 启动服务并打开 `http://127.0.0.1:8000`

## 注册为短命令

运行一次：

```powershell
cd "F:\Desktop\ServiceAgent\Release\ServiceAgent-v0.9.0"
powershell -NoProfile -ExecutionPolicy Bypass -File ".\install-service-agent.ps1"
```

之后新开终端只需输入：

```powershell
service-agent
```

## 常用参数

不自动打开浏览器：

```powershell
service-agent -NoBrowser
```

只检查启动环境：

```powershell
service-agent -Check
```

服务运行期间按 `Ctrl+C` 停止。
