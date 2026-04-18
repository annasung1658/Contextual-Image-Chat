AI 성능 평가 작업 폴더
eval_ai 파트 실행 가이드 
#1. 사전 준비 (Prerequisites)
이 코드는 로컬에서 **LLM(KoBART)**을 직접 구동하므로, 파이썬이 설치된 환경에서 아래 라이브러리 설치가 필요합니다.

PowerShell
#필수 라이브러리 설치
pip install pandas psycopg2-binary torch transformers openpyxl

#2. 가상환경 설정 및 실행 (VS Code 권장)
폴더 이동: eval_ai 폴더로 이동합니다.

가상환경 생성 및 활성화:

PowerShell
python -m venv venv
.\venv\Scripts\activate

#3. 코드 실행 순서:
Step 1. 데이터 분석 및 DB 업로드:

PowerShell
python upload_excel_to_db.py
(실행 시 test.csv 데이터를 읽어 KoBART 모델이 분석 후 Neon DB에 저장합니다.)

Step 2. 성능 결과 확인:

PowerShell
python evaluate_final.py
(DB에 저장된 데이터와 정답지를 비교하여 SBERT 기반 유사도 점수를 출력합니다.)

#⚠️ 실행 전 주의사항 (필독!)
팀원들이 실행할 때 에러가 날 수 있는 두 가지 포인트를 꼭 짚어주세요.

DB 접속 주소 (DB_URL):

현재 코드에는 사용자님의 Neon DB 주소가 들어있습니다. 만약 팀원이 본인의 DB를 쓰고 싶다면 코드 상단의 DB_URL을 수정해야 한다고 알려주세요.

데이터 파일 (test.csv):

upload_excel_to_db.py와 같은 폴더에 반드시 test.csv 파일이 있어야 실행됩니다. (깃허브에 함께 올려두었으니 그대로 받으면 된다고 말해주세요.)

모델 다운로드 시간:

처음 실행 시 HuggingFace에서 AI 모델(약 500MB~1GB)을 다운로드하므로, 네트워크 환경에 따라 수 분이 소요될 수 있음을 미리 알려주세요.
