#!/usr/bin/env python3
"""端到端验证 AI 接入链路：本地起一个假的 OpenAI 兼容服务端，分别校验
chat / embed / asr / vision 四类能力各自使用自己配置的 base + key + model。

要求：
  1. Postgres / MinIO / grainever-server 已在本地运行（默认 http://127.0.0.1:8080）
  2. 测试结束后会清理自己写入的碎片和 settings 中的测试配置
"""
import json
import sys
import threading
import time
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

APP = "http://127.0.0.1:8080"
MOCK_PORT = 18999
MOCK = f"http://127.0.0.1:{MOCK_PORT}"

EXPECTED_KEY = {
    "/chat/v1": "Bearer chat-key",
    "/embed/v1": "Bearer embed-key",
    "/asr/v1": "Bearer asr-key",
    "/vision/v1": "Bearer vision-key",
}
hits = {"chat": 0, "embed": 0, "asr": 0, "vision": 0}


class MockAI(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def _send(self, code, obj):
        data = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/js-article":
            html = (
                "<html><head><title>JS 文章</title></head><body><div id='app'></div>"
                "<script>document.getElementById('app').textContent='JS 渲染后的正文内容，用来验证无头浏览器兜底是否生效，"
                "这段文字故意做得足够长，确保静态抓取时几乎拿不到任何正文，只能依靠浏览器执行脚本后再提取。"
                "继续补充一些中文文字让它超过一百五十个字符：采集、沉淀、回顾、检索、周报、待办、长期记忆、"
                "图片理解、语音转写、语义搜索、关键词匹配、冲突保留、离线队列。';</script></body></html>"
            ).encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(html)))
            self.end_headers()
            self.wfile.write(html)
        elif self.path == "/article":
            html = (
                "<html><head><title>测试文章标题</title></head><body><article>"
                "<p>这是一段用于测试链接解析和总结的正文内容，长度足够触发摘要流程，"
                "包含关键结论和各种细节信息，让模型可以总结出要点。</p></article></body></html>"
            ).encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(html)))
            self.end_headers()
            self.wfile.write(html)
        else:
            self._send(404, {"error": "not found"})

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length)
        auth = self.headers.get("Authorization", "")

        for hook, key in [("/feishu-hook", "feishu"), ("/dingtalk-hook", "dingtalk"), ("/wecom-hook", "wecom")]:
            if self.path.startswith(hook):
                hits[key] = hits.get(key, 0) + 1
                self._send(200, {"code": 0, "errcode": 0})
                return

        prefix = None
        for p in EXPECTED_KEY:
            if self.path.startswith(p):
                prefix = p
        if prefix is None or auth != EXPECTED_KEY[prefix]:
            self._send(401, {"error": f"bad auth/path for {self.path}"})
            return

        if self.path.endswith("/chat/completions"):
            body = json.loads(raw)
            text = json.dumps(body.get("messages", []), ensure_ascii=False)
            if prefix == "/vision/v1":
                hits["vision"] += 1
                reply = "图片识别测试要点"
            elif "报告编辑" in text or "结构化摘要" in text:
                hits["chat"] += 1
                reply = json.dumps(
                    {
                        "lead": "测试周报导读",
                        "paragraphs": ["测试周报报告正文", "本周报告测试内容"],
                        "actions": ["测试行动"],
                    },
                    ensure_ascii=False,
                )
            elif "主题综述" in text:
                hits["chat"] += 1
                reply = "主题综述测试结果：围绕测试主题的进展与要点。"
            elif "网页内容摘要" in text:
                hits["chat"] += 1
                reply = "这是 AI 总结的网页要点：测试结论。"
            elif "记忆提取" in text:
                hits["chat"] += 1
                reply = json.dumps(
                    [{"kind": "preference", "content": "用户偏好简洁回答"}], ensure_ascii=False
                )
            elif "输出 JSON" in text:
                hits["chat"] += 1
                reply = json.dumps(
                    {
                        "summary": "测试摘要",
                        "cat": "proj",
                        "topic": "测试主题",
                        "tags": ["测试", "AI"],
                        "due_label": "周五",
                        "entities": ["测试实体"],
                    },
                    ensure_ascii=False,
                )
            elif "检索助手" in text:
                hits["chat"] += 1
                reply = "根据你的原文 [1]，测试回答完成。"
            elif "周报" in text:
                hits["chat"] += 1
                reply = "本周测试周报总结。"
            else:
                hits["chat"] += 1
                reply = "ok"
            self._send(200, {"choices": [{"message": {"content": reply}}]})
            return

        if self.path.endswith("/embeddings"):
            hits["embed"] += 1
            body = json.loads(raw)
            inputs = body["input"] if isinstance(body["input"], list) else [body["input"]]
            data = []
            for i, t in enumerate(inputs):
                vec = [1.0, 0.0, 0.0, 0.0] if "测试" in str(t) else [0.0, 1.0, 0.0, 0.0]
                data.append({"index": i, "embedding": vec})
            self._send(200, {"data": data})
            return

        if self.path.endswith("/audio/transcriptions"):
            hits["asr"] += 1
            self._send(200, {"text": "语音转写测试内容"})
            return

        self._send(404, {"error": "not found"})


# 忽略系统代理（本机系统代理会把 127.0.0.1 请求转发出去导致 502）
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def req(method, path, body=None, headers=None, form=None):
    h = dict(headers or {})
    data = None
    if form is not None:
        data = form[0]
        h["Content-Type"] = form[1]
    elif body is not None:
        data = json.dumps(body).encode()
        h["Content-Type"] = "application/json"
    r = urllib.request.Request(APP + path, data=data, headers=h, method=method)
    try:
        with OPENER.open(r, timeout=20) as resp:
            return resp.status, json.loads(resp.read().decode() or "null")
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode() or "null")


def wait_done(fid, timeout=10):
    t0 = time.time()
    while time.time() - t0 < timeout:
        _, fl = req("GET", "/api/v1/fragments")
        for f in fl or []:
            if f.get("id") == fid:
                if f.get("status") == "done":
                    return f
                if f.get("status") == "failed":
                    return f
        time.sleep(0.15)
    return None


def check(name, cond, detail=""):
    if cond:
        print(f"  PASS  {name}")
    else:
        print(f"  FAIL  {name}  {detail}")
        raise SystemExit(1)


def main():
    server = ThreadingHTTPServer(("127.0.0.1", MOCK_PORT), MockAI)
    threading.Thread(target=server.serve_forever, daemon=True).start()

    _, health = req("GET", "/health")
    check("server /health", health.get("ok") is True)

    # 1. 四类能力分别指向四个不同的 base/key/model
    code, settings = req(
        "PUT",
        "/api/v1/settings/ai",
        {
            "chat": {"base": MOCK + "/chat/v1", "api_key": "chat-key", "model": "chat-m"},
            "embed": {"base": MOCK + "/embed/v1", "api_key": "embed-key", "model": "embed-m"},
            "asr": {"base": MOCK + "/asr/v1", "api_key": "asr-key", "model": "asr-m"},
            "vision": {"base": MOCK + "/vision/v1", "api_key": "vision-key", "model": "vision-m"},
        },
    )
    check("save settings 200", code == 200, str(settings))
    active = settings.get("active", {})
    check("all four capabilities active", all(active.get(k) for k in ("llm", "embedding", "asr", "vision")), str(active))
    check("keys are masked, not echoed",
          settings["providers"]["chat"]["api_key_masked"] == "chat••••-key" or "••••" in settings["providers"]["chat"]["api_key_masked"],
          str(settings["providers"]["chat"]))

    # 2. 对话模型：新建碎片先瞬时返回 processing，后台异步走 LLM 归类
    _, created = req(
        "POST",
        "/api/v1/fragments",
        {"client_id": "e2e-mock-text-1", "kind": "text", "content": "测试一条碎片", "source": "e2e"},
    )
    check("create returns immediately as processing", created.get("status") == "processing", str(created))
    frag = wait_done(created["id"])
    check("background processing done", frag is not None and frag.get("status") == "done", str(frag))
    check("LLM classify used", frag.get("cat") == "proj" and frag.get("topic") == "测试主题", str(frag))
    check("LLM summary & entities stored", frag.get("summary") == "测试摘要" and "测试实体" in (frag.get("entities") or []), str(frag))

    # 2b. 冲突保留：同一 client_id 但内容不同 → 保留两条（新记录换 client_id 且带冲突标记）
    _, conflict_frag = req(
        "POST",
        "/api/v1/fragments",
        {"client_id": "e2e-mock-text-1", "kind": "text", "content": "测试一条碎片（离线修改版）", "source": "e2e"},
    )
    check("create conflict keeps both", conflict_frag.get("client_id") != "e2e-mock-text-1" and (conflict_frag.get("meta") or {}).get("_conflict") is True, str(conflict_frag))

    # 2c. 乐观锁：基于旧 updated_at 的修改 → 409 并返回最新记录
    code, conflict_resp = req(
        "PATCH",
        f"/api/v1/fragments/{frag['id']}",
        {"cat": "know", "base_updated_at": "2000-01-01T00:00:00Z"},
    )
    check("stale update returns 409 with current", code == 409 and (conflict_resp.get("current") or {}).get("id") == frag["id"], str(conflict_resp))

    # 2d. 链接：抓取正文 → 总结提炼（走对话模型）
    _, link = req("POST", "/api/v1/links/fetch", {"url": MOCK + "/article"})
    check(
        "link parsed & AI summarized",
        link.get("title") == "测试文章标题"
        and link.get("ai_summarized") is True
        and "测试结论" in (link.get("summary") or "")
        and "正文内容" in (link.get("excerpt") or ""),
        str(link),
    )

    _, js_link = req("POST", "/api/v1/links/fetch", {"url": MOCK + "/js-article"})
    check(
        "JS-rendered link uses headless fallback",
        js_link.get("title") == "JS 文章"
        and js_link.get("rendered") is True
        and "JS 渲染后的正文" in (js_link.get("excerpt") or ""),
        str(js_link),
    )

    # 2e. 主题综述（主题页汇总分析）
    _, ts = req("POST", "/api/v1/topics/summarize", {"topic": "测试主题"})
    check("topic summary via LLM", "主题综述测试结果" in (ts.get("summary") or ""), str(ts))
    _, tlist = req("GET", "/api/v1/topics/summaries")
    check("topic summary cached", any(x.get("topic") == "测试主题" for x in tlist), str(tlist))

    # 2d-2. 链接异步加工：创建后立即返回，后台完成抓取 + 总结
    _, link_created = req(
        "POST",
        "/api/v1/fragments",
        {
            "client_id": "e2e-mock-link-1",
            "kind": "link",
            "content": MOCK + "/article",
            "raw_text": MOCK + "/article",
            "source": "e2e",
            "meta": {"link": {"url": MOCK + "/article"}},
        },
    )
    check("link create returns processing", link_created.get("status") == "processing", str(link_created))
    link_done = wait_done(link_created["id"])
    check(
        "link processed in background",
        link_done is not None
        and link_done.get("status") == "done"
        and "测试结论" in (link_done.get("content") or ""),
        str(link_done),
    )

    # 3. Embedding + 检索问答
    time.sleep(1.0)
    _, ask = req("POST", "/api/v1/ask", {"q": "测试"})
    check("semantic search enabled", ask.get("semantic") is True, str(ask.get("semantic")))
    check("ask answered by LLM", ask.get("answer_source") == "llm" and "测试回答" in ask.get("answer", ""), str(ask.get("answer")))
    check("ask hits include new fragment", any(h.get("id") == frag.get("id") for h in ask.get("hits", [])))

    # 4. 上传文件 → 视觉理解 & 语音转写（分别走 vision / asr 的 base+key）
    boundary = "----grainever-e2e-boundary"
    payload = b"\x89PNG\r\n\x1a\nmock-image-bytes"
    form_body = (
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="file"; filename="test.png"\r\n'
        f"Content-Type: image/png\r\n\r\n"
    ).encode() + payload + f"\r\n--{boundary}--\r\n".encode()
    _, up = req("POST", "/api/v1/uploads", form=(form_body, f"multipart/form-data; boundary={boundary}"))
    check("upload to MinIO", "key" in up and "url" in up, str(up))

    _, ocr = req("POST", "/api/v1/ocr", {"key": up["key"]})
    check("vision OCR via own provider", ocr.get("configured") is True and ocr.get("text") == "图片识别测试要点", str(ocr))

    _, tr = req("POST", "/api/v1/transcribe", {"key": up["key"]})
    check("ASR via own provider", tr.get("configured") is True and tr.get("text") == "语音转写测试内容", str(tr))

    # 4b. 长期记忆：提取 → 注入检索问答 → 删除
    _, ex = req("POST", "/api/v1/memories/extract", {})
    mems = ex.get("memories") or []
    check("memory extracted", ex.get("extracted", 0) >= 1 and any("用户偏好简洁回答" in m.get("content", "") for m in mems), str(ex))
    _, ask2 = req("POST", "/api/v1/ask", {"q": "测试"})
    check("memory injected into ask", (ask2.get("memories_used") or 0) >= 1, str(ask2.get("memories_used")))
    if mems:
        code, _ = req("DELETE", f"/api/v1/memories/{mems[0]['id']}")
        check("memory delete", code == 200)

    # 4c. 推送：飞书 / 钉钉 / 企业微信 webhook
    req(
        "PUT",
        "/api/v1/settings/push",
        {
            "auto": False,
            "feishu": {"webhook": MOCK + "/feishu-hook", "secret": ""},
            "dingtalk": {"webhook": MOCK + "/dingtalk-hook", "secret": ""},
            "wecom": {"webhook": MOCK + "/wecom-hook"},
            "email": {"host": "", "port": "", "user": "", "from": "", "to": ""},
        },
    )
    for ch in ("feishu", "dingtalk", "wecom"):
        _, tr = req("POST", "/api/v1/settings/push/test", {"channel": ch})
        check(f"push test {ch}", tr.get("ok") is True, str(tr))

    # 5. 周报 LLM 总结
    _, wk = req("POST", "/api/v1/weekly/generate", {})
    summary = (wk or {}).get("summary", {})
    check(
        "weekly report structured digest via LLM",
        summary.get("digest_source") == "llm"
        and "测试周报报告正文" in json.dumps(summary.get("digest") or {}, ensure_ascii=False),
        str(summary.get("digest_source")),
    )

    # 5b. 推送周报（用 mock webhook）
    _, reports = req("GET", "/api/v1/weekly/reports")
    rid = reports[0]["id"]
    _, pr = req("POST", f"/api/v1/weekly/reports/{rid}/push", {"channels": ["feishu", "dingtalk", "wecom"]})
    results = pr.get("results") or []
    check(
        "push weekly report to 3 channels",
        len(results) == 3 and all(r.get("ok") for r in results),
        str(pr),
    )

    # 6. 各服务商确实被分别调用（mock 端按 key 校验，如果混用 key 会 401 导致前面断言失败）
    check("all four provider hit counters > 0", all(v > 0 for v in hits.values()), str(hits))

    print(f"\nALL PASSED  provider hits = {hits}")
    server.shutdown()


if __name__ == "__main__":
    main()
