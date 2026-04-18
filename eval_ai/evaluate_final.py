import psycopg2
import pandas as pd
import json
import os
from sklearn.metrics import accuracy_score
from sentence_transformers import SentenceTransformer, util

# DB 주소
DB_URL = "postgresql://neondb_owner:npg_vuIAzHq2e0So@ep-bitter-heart-am4obej4-pooler.c-5.us-east-1.aws.neon.tech/neondb?sslmode=require"

def run_evaluation():
    try:
        # 1. 모델 로드 (처음 실행 시 다운로드 시간이 1~2분 정도 소요됩니다)
        print("🤖 한국어 SBERT 모델 로딩 중... (잠시만 기다려주세요)")
        model = SentenceTransformer('jhgan/ko-sbert-sts')
        # 2. DB 데이터 가져오기
        print("🔍 DB 데이터 로드 중...")
        conn = psycopg2.connect(DB_URL)
        db_df = pd.read_sql("SELECT file_name, gemini_analysis FROM photos", conn)
        conn.close()

        # 3. 정답지(Excel) 읽기
        print("📖 정답지 읽는 중...")
        csv_path = r'C:\Users\jhjjh\OneDrive\바탕 화면\EvalModel\test.csv'
        gt_df = pd.read_excel(csv_path, engine='openpyxl')
        gt_df.columns = ['파일명', '카테고리', '태그', '사진_묘사', '장소', '시간']

        # 4. 데이터 추출 및 보정
        def extract_ai_data(analysis_str):
            try:
                data = json.loads(analysis_str)
                cat = data.get('category', 'Unknown')
                if cat in ['인물', 'Person']: cat = '사람'
                return pd.Series([cat, data.get('description', '')])
            except:
                return pd.Series(['Error', ''])

        db_df[['ai_cat', 'ai_desc']] = db_df['gemini_analysis'].apply(extract_ai_data)
        gt_df['카테고리'] = gt_df['카테고리'].replace(['인물', 'Person'], '사람')

        # 5. 매칭
        merged = pd.merge(db_df, gt_df, left_on=db_df['file_name'].str.strip().str.lower(), 
                          right_on=gt_df['파일명'].str.strip().str.lower())

        # 6. SBERT 기반 의미론적 유사도 계산 
        print("🧠 의미론적 유사도 분석 시작...")
        
        # 모든 문장을 리스트로 추출
        gt_sentences = merged['사진_묘사'].astype(str).tolist()
        ai_sentences = merged['ai_desc'].astype(str).tolist()

        # 문장을 벡터로 변환 (Embedding)
        gt_embeddings = model.encode(gt_sentences, convert_to_tensor=True)
        ai_embeddings = model.encode(ai_sentences, convert_to_tensor=True)

        # 코사인 유사도 계산
        # util.cos_sim은 대각선 요소(각 쌍의 유사도)를 추출해야 함
        cosine_scores = util.cos_sim(gt_embeddings, ai_embeddings)
        
        # 각 쌍(1:1 매칭)의 점수만 추출
        similarities = [cosine_scores[i][i].item() for i in range(len(merged))]
        merged['similarity_score'] = similarities

        # 7. 결과 출력
        print("\n" + "="*40)
        print("      AI 모델 SBERT 기반 최종 성능 보고서      ")
        print("="*40)
        print(f"1. 분류 정확도: {accuracy_score(merged['카테고리'], merged['ai_cat']):.2%}")
        print(f"2. 문장 의미 유사도(SBERT): {merged['similarity_score'].mean():.2%}")
        print("-" * 40)

    except Exception as e:
        print(f"❌ 에러 발생: {e}")

if __name__ == "__main__":
    run_evaluation()
