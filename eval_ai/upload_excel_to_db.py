import pandas as pd
import psycopg2
import json
import torch
import os
from transformers import PreTrainedTokenizerFast, BartForConditionalGeneration

# 1. DB 설정
DB_URL = os.getenv("postgresql://neondb_owner:npg_vuIAzHq2e0So@ep-bitter-heart-am4obej4-pooler.c-5.us-east-1.aws.neon.tech/neondb?sslmode=require")

def upload():
    try:
        # 모델 로드
        print("🤖 KoBART 요약 모델을 로드 중입니다...")
        model_name = "digit82/kobart-summarization"
        tokenizer = PreTrainedTokenizerFast.from_pretrained(model_name)
        model = BartForConditionalGeneration.from_pretrained(model_name)

        # 엑셀 파일 읽기
        df = pd.read_excel('test.csv', engine='openpyxl')
        conn = psycopg2.connect(DB_URL)
        cur = conn.cursor()

        print(f"📊 총 {len(df)}개의 데이터를 정밀 분석 후 DB에 저장합니다...")
        
        # 기존 데이터 삭제
        cur.execute("DELETE FROM photos")

        for _, row in df.iterrows():
            file_name = row['파일명']
            origin_desc = str(row['사진 묘사']).strip()

             # 핵심 수정: 요약하지 말고 원문을 그대로 사용
            clean_summary = origin_desc
            # ------------------------------------------

            analysis_result = {
                "category": row['카테고리'],
                "tag": row['태그'],
                "description": clean_summary,
                "location": row['장소'],
                "time": row['시간']
            }

            # DB 저장
            cur.execute(
                """
                INSERT INTO photos (file_name, gemini_analysis, storage_url, user_id) 
                VALUES (%s, %s, %s, %s)
                """,
                (
                    file_name, 
                    json.dumps(analysis_result, ensure_ascii=False),
                    f"https://dummy-url.com/{file_name}",
                    "995053080306"
                )
            )
            print(f"✅ 정제 완료: {file_name} -> {clean_summary}")

        conn.commit()
        cur.close()
        conn.close()
        print("\n✨ 모든 작업이 완료되었습니다! 이제 'evaluate_final.py'를 실행하세요.")

    except Exception as e:
        print(f"❌ 에러 발생: {e}")

if __name__ == "__main__":
    upload()