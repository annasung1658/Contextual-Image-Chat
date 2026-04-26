AI 성능 평가 작업 폴더

eval_ai 파트 실행 가이드

1. 사전 준비 (Prerequisites)
이 코드는 로컬에서 **LLM(KoBART)**을 직접 구동하므로, 파이썬이 설치된 환경에서 아래 라이브러리 설치가 필요합니다.

PowerShell

필수 라이브러리 설치

pip install pandas psycopg2-binary torch transformers openpyxl

2. 가상환경 설정 및 실행 (VS Code 권장)
폴더 이동: eval_ai 폴더로 이동합니다.

가상환경 생성 및 활성화:

PowerShell

python -m venv venv
.\venv\Scripts\activate

3. 코드 실행 순서:
   
Step 1. 데이터 분석 및 DB 업로드:

PowerShell

python upload_excel_to_db.py


Step 2. 성능 결과 확인:

PowerShell

python evaluate_final.py


