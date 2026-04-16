import psycopg2
# 사용자님의 DATABASE_URL을 그대로 넣으세요
DB_URL = "postgresql://neondb_owner:npg_vuIAzHq2e0So@ep-bitter-heart-am4obej4-pooler.c-5.us-east-1.aws.neon.tech/neondb?sslmode=require"

try:
    conn = psycopg2.connect(DB_URL)
    cur = conn.cursor()
    cur.execute("SELECT count(*) FROM photos")
    count = cur.fetchone()[0]
    print(f"🔥 현재 DB에 쌓여있는 사진 데이터: {count}개")
    conn.close()
except Exception as e:
    print(f"❌ DB 접속 실패: {e}")