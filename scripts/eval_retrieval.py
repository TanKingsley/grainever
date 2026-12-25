#!/usr/bin/env python3
"""检索离线评测：对比关键词 / 向量 / 混合排序的 Recall@K、MRR@K、nDCG@K 与耗时。

用法：
  GRAINEVER_TOKEN=<登录后的 JWT> \
  python3 scripts/eval_retrieval.py \
    --base-url https://grainever.huggingbe.cn \
    --dataset scripts/eval_retrieval_dataset.example.jsonl \
    --limit 10

数据集为 JSONL，每行一条：
  {"query": "问题或关键词", "relevant": [{"id": "碎片 UUID", "grade": 3}, {"id": "...", "grade": 1}]}
也可以简化为 {"query": "...", "relevant": ["uuid1", "uuid2"]}（默认 grade=3）。
相关碎片来自当前登录账号的碎片库；服务端会按账号隔离数据。
"""
import argparse
import json
import math
import os
import sys
import urllib.error
import urllib.request


def post_json(url: str, payload: dict, token: str) -> dict:
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "Accept": "application/json",
            "Authorization": f"Bearer {token}",
        },
    )
    with urllib.request.urlopen(req, timeout=120) as res:
        return json.loads(res.read().decode("utf-8"))


def load_dataset(path: str):
    items = []
    with open(path, "r", encoding="utf-8") as f:
        for lineno, line in enumerate(f, 1):
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            try:
                obj = json.loads(line)
            except json.JSONDecodeError as e:
                raise SystemExit(f"{path}:{lineno} JSON 解析失败: {e}")
            query = str(obj.get("query", "")).strip()
            if not query:
                continue
            rel = {}
            for x in obj.get("relevant", []):
                if isinstance(x, str):
                    rel[x] = 3
                elif isinstance(x, dict) and x.get("id"):
                    rel[str(x["id"])] = int(x.get("grade", 3) or 3)
            items.append({"query": query, "relevant": rel})
    return items


def score_ranking(ranked_ids, rel: dict, k: int):
    top = ranked_ids[:k]
    if not rel:
        return {"recall": 0.0, "mrr": 0.0, "ndcg": 0.0}
    hit_ids = set(top)
    recall = len(hit_ids & set(rel.keys())) / max(1, len(rel))

    mrr = 0.0
    for i, fid in enumerate(top, 1):
        if fid in rel:
            mrr = 1.0 / i
            break

    dcg = 0.0
    for i, fid in enumerate(top, 1):
        g = rel.get(fid, 0)
        if g > 0:
            dcg += g / math.log2(i + 1)
    ideal_grades = sorted(rel.values(), reverse=True)[:k]
    idcg = sum(g / math.log2(i + 1) for i, g in enumerate(ideal_grades, 1))
    ndcg = (dcg / idcg) if idcg > 0 else 0.0
    return {"recall": recall, "mrr": mrr, "ndcg": ndcg}


def main():
    parser = argparse.ArgumentParser(description="GrainEver 检索评测（keyword / vector / hybrid）")
    parser.add_argument("--base-url", default="http://127.0.0.1:8080")
    parser.add_argument("--token", default=os.environ.get("GRAINEVER_TOKEN", ""))
    parser.add_argument("--dataset", default="scripts/eval_retrieval_dataset.example.jsonl")
    parser.add_argument("--limit", type=int, default=10)
    parser.add_argument("--modes", default="keyword,vector,hybrid")
    parser.add_argument("--out", default="", help="可选：把每查询结果写入 JSON 文件")
    args = parser.parse_args()

    if not args.token:
        raise SystemExit("缺少 token：请通过 --token 或环境变量 GRAINEVER_TOKEN 提供登录后的 JWT")
    base = args.base_url.rstrip("/")
    modes = [m.strip().lower() for m in args.modes.split(",") if m.strip()]
    dataset = load_dataset(args.dataset)
    if not dataset:
        raise SystemExit("评测集为空")

    per_mode = {}
    for mode in modes:
        rows = []
        for item in dataset:
            try:
                res = post_json(
                    f"{base}/api/v1/eval/retrieval",
                    {"q": item["query"], "mode": mode, "limit": args.limit},
                    args.token,
                )
            except urllib.error.HTTPError as e:
                body = e.read().decode("utf-8", "ignore")
                print(f"[{mode}] 请求失败 HTTP {e.code}: {body}", file=sys.stderr)
                sys.exit(1)
            except Exception as e:
                print(f"[{mode}] 请求失败: {e}", file=sys.stderr)
                sys.exit(1)
            ranked = [h["id"] for h in res.get("hits", [])]
            metrics = score_ranking(ranked, item["relevant"], args.limit)
            metrics.update(
                {
                    "query": item["query"],
                    "mode": mode,
                    "latency_ms": res.get("latency_ms", 0),
                    "hits": ranked,
                }
            )
            rows.append(metrics)
        n = len(rows)
        per_mode[mode] = {
            "avg_recall": sum(r["recall"] for r in rows) / n,
            "avg_mrr": sum(r["mrr"] for r in rows) / n,
            "avg_ndcg": sum(r["ndcg"] for r in rows) / n,
            "avg_latency_ms": sum(r["latency_ms"] for r in rows) / n,
            "rows": rows,
        }

    print(f"\n评测集：{args.dataset}（{len(dataset)} 条），K={args.limit}")
    print(f"{'mode':<10} {'Recall@K':>10} {'MRR@K':>10} {'nDCG@K':>10} {'avg_ms':>10}")
    for mode in modes:
        m = per_mode[mode]
        print(
            f"{mode:<10} {m['avg_recall']:>10.4f} {m['avg_mrr']:>10.4f} "
            f"{m['avg_ndcg']:>10.4f} {m['avg_latency_ms']:>10.1f}"
        )

    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump(per_mode, f, ensure_ascii=False, indent=2)
        print(f"\n明细已写入：{args.out}")


if __name__ == "__main__":
    main()
