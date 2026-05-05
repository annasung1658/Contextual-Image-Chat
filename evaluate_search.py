"""
사진 검색 시스템 성능 평가 코드
=====================================
측정 지표: Precision@K, Recall@K, MRR (Mean Reciprocal Rank)
비교 대상: 키워드만 / 벡터만 / 하이브리드(본 시스템)

사용법:
  1. GROUND_TRUTH에 테스트 쿼리와 정답 사진 ID를 입력하세요
  2. API_URL, API_KEY, USER_ID를 본인 설정에 맞게 변경하세요
  3. python evaluate_search.py
"""

import requests
import json
import time
import statistics
from dataclasses import dataclass, field
from typing import Optional
import csv

# ─── 설정 ────────────────────────────────────────────────────────────────────
API_URL  = "http://localhost:12345/api/search"   # 서버 주소
API_KEY  = ""                  # requireApiKey 미들웨어용
USER_ID  = ""                  # requireUserId 미들웨어용
TOP_K    = [6]                              # 평가할 K값 목록


# ─── Ground Truth (직접 채워야 함) ───────────────────────────────────────────
#
# relevant_ids: 이 쿼리에서 "관련 있다"고 사람이 직접 판단한 사진 ID 목록
# 사진 DB에서 ID를 확인해서 직접 입력하세요.
#
GROUND_TRUTH = [
    {
        "query": "검은 고양이 사진",
        "relevant_ids": ["2a492e86-f4d8-492b-b82b-4ea1fd83962d", "c0a33b11-fab9-4b13-aa5b-55f5cac5b12a", "4b2c0026-aaf8-43fd-93a6-9776fc365425"],
    },
    {
        "query": "사그라다 파밀리아 사진",
        "relevant_ids": ["06b33f37-d444-4877-bcdb-f85b83a82e81", "6e93a8be-b4a0-4c18-8bb5-9bdb6878b56d","780fa4de-021a-4981-b147-9b3a716628d9","7acd76d6-e599-489f-afe1-b5cd0c3feb6d","badabafc-1cac-47cd-aeed-2463d582bc1c"],
    },
    {
        "query": "4월달에 먹은 음식 사진",
        "relevant_ids": ["f5c9079a-3903-429b-baa0-a0dc414bb23a", "1c8e3ef5-302d-4e83-8202-8b864d90cb81", "fc259108-7c1c-4d5e-a7ec-5f562d28f525","7efed4c4-6fcb-4bb5-b155-087adebe1ada","4841570b-6aaf-401e-8388-0c007c3213e6"],
    },
    {
        "query": "주식 캡쳐 사진",
        "relevant_ids": ["e8be32b3-8f03-46e6-a739-be2c72a4e324", "001f34df-b2f9-4209-a8fe-c7398dc4edf5"],
    },
    {
        "query": "독일어 강의 사진",
        "relevant_ids": ["df141c6f-6bf8-4452-b5f1-70f465e2f01b", "d75521c2-d802-4c51-9f87-aee5ed76440f", "2f16ae0a-2fd6-457b-9f2b-b7ffd9afcbeb"],
    },
    {
        "query": "마인크래프트 게임 사진",
        "relevant_ids": ["69381260-5e92-44b7-9976-8d7fc3660668", "e180a2df-bd74-40ca-a4aa-6d3589ed1553", "5db825df-ab53-437e-9189-9550db6c930a", "662e10ab-ddeb-46e4-bc5c-317f69347638"],
    },
    {
        "query": "중간고사 공지사항",
        "relevant_ids": ["c68b2be9-6f1b-4fbe-a529-798de84108ed", "e99101f6-78a3-4a05-b5c1-b733c224162b", "b9c2f417-fd48-4dab-838d-369f4834f501", "a7a4c1ba-8837-4b74-896b-90c22aebc6c3"],
    },
    {
        "query": "벚꽃 사진",
        "relevant_ids": ["499deb6b-1532-4abe-96d9-4981839563db", "6fd532cc-ab1d-43e4-956c-77e8f769053f", "b3c47d2c-088a-4891-b516-c50a1cc15b86"],
    },
    {
        "query": "친구들과 카페 간 사진",
        "relevant_ids": ["5693fe30-e14a-48ac-b00d-25972cfd9684", "2c124636-25dd-4979-bcdf-6119e63b61dc"],
    },
    {
        "query": "검은 고양이 사진",
        "relevant_ids": ["2a492e86-f4d8-492b-b82b-4ea1fd83962d", "c0a33b11-fab9-4b13-aa5b-55f5cac5b12a", "4b2c0026-aaf8-43fd-93a6-9776fc365425"],
    },
    {
        "query": "어릴때 사진",
        "relevant_ids": ["7a01f918-c449-4620-83af-98abc607a904", "9c6c47c7-38db-4978-ac17-11a71b86d4a3", "5cb6e5e5-0c3c-4f43-915a-bd887935dbc5"],
    },
    {
        "query": "수원에서 찍은 사진",
        "relevant_ids": ["f5c9079a-3903-429b-baa0-a0dc414bb23a", "7efed4c4-6fcb-4bb5-b155-087adebe1ada","4841570b-6aaf-401e-8388-0c007c3213e6","df141c6f-6bf8-4452-b5f1-70f465e2f01b","d75521c2-d802-4c51-9f87-aee5ed76440f","b3c47d2c-088a-4891-b516-c50a1cc15b86","2f16ae0a-2fd6-457b-9f2b-b7ffd9afcbeb"],
    },
    # 쿼리를 20~30개 정도 채우면 신뢰도 높은 결과가 나옵니다
]


# ─── 데이터 구조 ──────────────────────────────────────────────────────────────
@dataclass
class QueryResult:
    """하나의 쿼리에 대한 평가 결과"""
    query: str
    relevant_ids: list[str]
    retrieved_ids: list[str]          # 시스템이 반환한 사진 ID 순서대로
    latency_sec: float                # API 응답 시간
    error: Optional[str] = None       # 에러 발생 시 메시지

@dataclass
class EvalReport:
    """전체 평가 결과 요약"""
    method_name: str
    query_results: list[QueryResult] = field(default_factory=list)


# ─── 지표 계산 함수 ───────────────────────────────────────────────────────────

def precision_at_k(relevant: list[str], retrieved: list[str], k: int) -> float:
    """
    Precision@K: 상위 K개 결과 중 정답 비율
    예) 상위 5개 중 정답이 2개면 → 2/5 = 0.4
    """
    if k == 0:
        return 0.0
    top_k = retrieved[:k]
    hits = sum(1 for r in top_k if r in relevant)
    return hits / k


def recall_at_k(relevant: list[str], retrieved: list[str], k: int) -> float:
    """
    Recall@K: 전체 정답 중 상위 K개 안에 있는 비율
    예) 정답이 3개인데 상위 5개 안에 2개 → 2/3 = 0.67
    """
    if not relevant:
        return 0.0
    top_k = retrieved[:k]
    hits = sum(1 for r in top_k if r in relevant)
    return hits / len(relevant)


def reciprocal_rank(relevant: list[str], retrieved: list[str]) -> float:
    """
    Reciprocal Rank: 첫 번째 정답이 몇 번째에 나오는가
    1위에 나오면 1.0 / 2위면 0.5 / 5위면 0.2 / 없으면 0.0
    """
    for i, r in enumerate(retrieved):
        if r in relevant:
            return 1.0 / (i + 1)
    return 0.0


def f1_score(p: float, r: float) -> float:
    """F1 = 2 * P * R / (P + R)"""
    if p + r == 0:
        return 0.0
    return 2 * p * r / (p + r)


# ─── API 호출 함수 ────────────────────────────────────────────────────────────

def call_search_api(query: str, limit: int = 20) -> tuple[list[str], float, Optional[str]]:
    """
    POST /api/search 호출 후 사진 ID 목록과 응답 시간 반환
    반환값: (id_list, latency_sec, error_or_None)
    """
    headers = {
        "Content-Type": "application/json",
        "x-api-key": API_KEY,        
        "x-user-id": USER_ID,        
    }
    body = {"query": query, "limit": limit}

    start = time.perf_counter()
    try:
        resp = requests.post(API_URL, json=body, headers=headers, timeout=30)
        latency = time.perf_counter() - start

        if resp.status_code != 200:
            return [], latency, f"HTTP {resp.status_code}: {resp.text[:200]}"

        data = resp.json()
        # results 배열에서 id만 순서대로 추출
        ids = [r["id"] for r in data.get("results", []) if "id" in r]
        return ids, latency, None

    except requests.exceptions.Timeout:
        return [], time.perf_counter() - start, "Timeout (30s)"
    except Exception as e:
        return [], time.perf_counter() - start, str(e)


# ─── 평가 실행 ────────────────────────────────────────────────────────────────

def run_evaluation(method_name: str, ground_truth: list[dict]) -> EvalReport:
    """
    전체 ground truth 쿼리를 돌리며 결과 수집
    """
    report = EvalReport(method_name=method_name)
    total = len(ground_truth)

    print(f"\n{'='*60}")
    print(f"  평가 시작: {method_name}")
    print(f"  총 쿼리 수: {total}개")
    print(f"{'='*60}")

    for i, item in enumerate(ground_truth, 1):
        query = item["query"]
        relevant = item["relevant_ids"]

        print(f"  [{i:2d}/{total}] 쿼리: '{query}' ... ", end="", flush=True)
        retrieved, latency, error = call_search_api(query)

        qr = QueryResult(
            query=query,
            relevant_ids=relevant,
            retrieved_ids=retrieved,
            latency_sec=latency,
            error=error,
        )
        report.query_results.append(qr)

        if error:
            print(f"ERROR ({error})")
        else:
            rr = reciprocal_rank(relevant, retrieved)
            p5 = precision_at_k(relevant, retrieved, 5)
            print(f"완료 ({latency:.2f}s) | RR={rr:.2f} | P@5={p5:.2f}")

        # 서버 부하 방지: 요청 사이 0.3초 대기
        time.sleep(0.3)

    return report


# ─── 결과 집계 및 출력 ────────────────────────────────────────────────────────

def aggregate_and_print(report: EvalReport, ks: list[int] = TOP_K):
    """
    수집된 QueryResult로부터 평균 지표를 계산하고 출력
    """
    valid = [qr for qr in report.query_results if qr.error is None]
    failed = [qr for qr in report.query_results if qr.error is not None]

    if not valid:
        print(f"\n[!] 유효한 결과 없음 (전부 에러)")
        return {}

    # MRR
    rr_scores = [reciprocal_rank(qr.relevant_ids, qr.retrieved_ids) for qr in valid]
    mrr = statistics.mean(rr_scores)

    # Precision@K, Recall@K, F1@K
    metrics: dict[str, float] = {"MRR": mrr}
    for k in ks:
        p_scores = [precision_at_k(qr.relevant_ids, qr.retrieved_ids, k) for qr in valid]
        r_scores = [recall_at_k(qr.relevant_ids, qr.retrieved_ids, k) for qr in valid]
        mean_p = statistics.mean(p_scores)
        mean_r = statistics.mean(r_scores)
        mean_f1 = f1_score(mean_p, mean_r)

        metrics[f"P@{k}"]  = mean_p
        metrics[f"R@{k}"]  = mean_r
        metrics[f"F1@{k}"] = mean_f1

    # 응답 시간
    latencies = [qr.latency_sec for qr in valid]
    metrics["avg_latency"] = statistics.mean(latencies)
    metrics["p95_latency"] = sorted(latencies)[int(len(latencies) * 0.95)]

    # 출력
    print(f"\n{'─'*60}")
    print(f"  📊 결과: {report.method_name}")
    print(f"{'─'*60}")
    print(f"  유효 쿼리: {len(valid)}개 / 실패: {len(failed)}개")
    print(f"  MRR       : {mrr:.4f}   (첫 번째 정답이 평균 몇 위에 등장하는가)")
    for k in ks:
        print(f"  P@{k:<3}     : {metrics[f'P@{k}']:.4f}   (상위 {k}개 중 정답 비율)")
        print(f"  R@{k:<3}     : {metrics[f'R@{k}']:.4f}   (전체 정답 중 상위 {k}개 안에 있는 비율)")
        print(f"  F1@{k:<3}    : {metrics[f'F1@{k}']:.4f}")
    print(f"  평균 응답  : {metrics['avg_latency']:.3f}s")
    print(f"  P95 응답   : {metrics['p95_latency']:.3f}s")

    if failed:
        print(f"\n  [!] 실패한 쿼리:")
        for qr in failed:
            print(f"      - '{qr.query}': {qr.error}")

    return metrics


def print_comparison_table(results: list[tuple[str, dict]]):
    """
    여러 방법의 결과를 나란히 표로 출력 (논문 테이블 형식)
    """
    if not results:
        return

    keys = [k for k in results[0][1].keys() if k not in ("avg_latency", "p95_latency")]

    col_w = 18
    header = f"{'지표':<12}" + "".join(f"{name:>{col_w}}" for name, _ in results)
    print(f"\n{'='*60}")
    print("  📋 최종 비교 테이블 (논문 Table 형식)")
    print(f"{'='*60}")
    print(f"  {header}")
    print(f"  {'─'*( 12 + col_w * len(results) )}")

    for key in keys:
        row = f"  {key:<12}"
        for _, metrics in results:
            val = metrics.get(key, 0.0)
            row += f"{val:>{col_w}.4f}"
        print(row)

    # 응답 시간 별도 출력
    print(f"  {'─'*( 12 + col_w * len(results) )}")
    for label in ("avg_latency", "p95_latency"):
        row = f"  {label:<12}"
        for _, metrics in results:
            val = metrics.get(label, 0.0)
            row += f"{val:>{col_w}.3f}s"
        print(row)


def save_csv(results: list[tuple[str, dict]], filename: str = "eval_results.csv"):
    """결과를 CSV로 저장 (엑셀에서 열어 그래프 그리기 편리)"""
    if not results:
        return
    keys = list(results[0][1].keys())
    with open(filename, "w", newline="", encoding="utf-8-sig") as f:
        writer = csv.writer(f)
        writer.writerow(["method"] + keys)
        for name, metrics in results:
            writer.writerow([name] + [f"{metrics.get(k, 0):.4f}" for k in keys])
    print(f"\n  💾 CSV 저장 완료: {filename}")


def save_per_query_csv(report: EvalReport, ks: list[int] = TOP_K,
                        filename: str = "eval_per_query.csv"):
    """쿼리별 세부 결과 CSV (어떤 쿼리가 약한지 파악용)"""
    with open(filename, "w", newline="", encoding="utf-8-sig") as f:
        writer = csv.writer(f)
        header = ["query", "relevant_count", "retrieved_count", "RR"]
        for k in ks:
            header += [f"P@{k}", f"R@{k}"]
        header += ["latency_sec", "error"]
        writer.writerow(header)

        for qr in report.query_results:
            row = [
                qr.query,
                len(qr.relevant_ids),
                len(qr.retrieved_ids),
                f"{reciprocal_rank(qr.relevant_ids, qr.retrieved_ids):.4f}",
            ]
            for k in ks:
                row.append(f"{precision_at_k(qr.relevant_ids, qr.retrieved_ids, k):.4f}")
                row.append(f"{recall_at_k(qr.relevant_ids, qr.retrieved_ids, k):.4f}")
            row += [f"{qr.latency_sec:.3f}", qr.error or ""]
            writer.writerow(row)
    print(f"  💾 쿼리별 CSV 저장: {filename}")


# ─── 메인 ─────────────────────────────────────────────────────────────────────

def main():
    print("\n🔍 사진 검색 시스템 성능 평가")
    print(f"   API: {API_URL}")
    print(f"   Ground Truth 쿼리: {len(GROUND_TRUTH)}개")
    print(f"   평가 K값: {TOP_K}")

    if not GROUND_TRUTH:
        print("\n[!] GROUND_TRUTH가 비어있습니다. 쿼리와 정답 ID를 먼저 채워주세요.")
        return

    # ── 현재 시스템(하이브리드) 평가 ──────────────────────────────────────────
    # 현재 코드는 하이브리드 방식(벡터+텍스트)이 기본이므로
    # 서버를 그대로 두고 평가하면 하이브리드 결과가 나옵니다.
    hybrid_report  = run_evaluation("하이브리드 (벡터0.7+텍스트0.3)", GROUND_TRUTH)
    hybrid_metrics = aggregate_and_print(hybrid_report)

    # ── 쿼리별 상세 저장 ──────────────────────────────────────────────────────
    save_per_query_csv(hybrid_report, filename="eval_per_query_hybrid.csv")

    # ── 비교 방법이 있다면 아래처럼 추가 ──────────────────────────────────────
    # (서버 코드를 변경해서 각각 실행하거나, API 파라미터로 모드를 바꿀 수 있다면)
    #
    keyword_report  = run_evaluation("키워드만", GROUND_TRUTH)
    keyword_metrics = aggregate_and_print(keyword_report)
    #
    vector_report   = run_evaluation("벡터만", GROUND_TRUTH)
    vector_metrics  = aggregate_and_print(vector_report)
    #
    all_results = [
         ("키워드만",             keyword_metrics),
         ("벡터만",               vector_metrics),
         ("하이브리드(본 시스템)", hybrid_metrics),
     ]
    
    print_comparison_table(all_results)
    save_csv(all_results)

    # 하이브리드만 실행한 경우
    all_results = [("하이브리드 (본 시스템)", hybrid_metrics)]
    print_comparison_table(all_results)
    save_csv(all_results, "eval_results.csv")

    print("\n✅ 평가 완료!")


if __name__ == "__main__":
    main()
