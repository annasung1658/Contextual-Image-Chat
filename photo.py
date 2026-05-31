import tkinter as tk
from tkinter import messagebox
from PIL import Image, ImageTk, ImageDraw

INITIAL_PHOTOS = [
    {"id": 1, "color": "#3b82f6", "date": "2025-07-15", "category": "풍경", "location": "부산 해운대", "tags": "여름 바다 휴가 여행 친구", "selected": False},
    {"id": 2, "color": "#10b981", "date": "2025-07-16", "category": "음식", "location": "부산 광안리", "tags": "삼겹살 고기 저녁 식사 친구들", "selected": False},
    {"id": 3, "color": "#f59e0b", "date": "2025-10-05", "category": "여행", "location": "제주도", "tags": "가을 억새밭 힐링 혼자 여행", "selected": False},
    {"id": 4, "color": "#ec4899", "date": "2026-01-01", "category": "추상", "location": "서울 집", "tags": "새해 파티 케이크 겨울 가족", "selected": False},
    {"id": 5, "color": "#8b5cf6", "date": "2026-04-12", "category": "자연", "location": "경주", "tags": "봄 벚꽃 나들이 데이트", "selected": False},
    {"id": 6, "color": "#6b7280", "date": "2026-05-20", "category": "자연", "location": "강원도 설악산", "tags": "등산 주말 운동 풍경 산", "selected": False},
]

class SmartPhotoOrganizerApp:
    def __init__(self, root):
        self.root = root
        self.root.title("Smart Photo Clean")
        self.root.geometry("1000x650")
        self.root.configure(bg="#f3f4f6")

        self.photos = INITIAL_PHOTOS
        self.selected_category = "전체"
        self.search_query = ""
        self.image_references = []

        self.create_header()
        self.create_body()
        self.render_photos()

    def create_header(self):
        self.header = tk.Frame(self.root, bg="white", height=70, bd=1, relief="groove")
        self.header.pack(fill="x", side="top")
        self.header.pack_propagate(False)

        title_label = tk.Label(self.header, text="📸 Smart Photo", font=("Arial", 14, "bold"), bg="white", fg="#111827")
        title_label.pack(side="left", padx=20, pady=15)

        search_frame = tk.Frame(self.header, bg="#f3f4f6", padx=5, pady=5, bd=0)
        search_frame.pack(side="left", padx=30, fill="x", expand=True)

        self.search_entry = tk.Entry(search_frame, font=("Arial", 11), bg="#f3f4f6", fg="#374151", bd=0, highlightthickness=0)
        self.search_entry.insert(0, "예시: '작년 여름 부산에서 친구들과 고기'")
        self.search_entry.bind("<FocusIn>", lambda e: self.search_entry.delete(0, 'end') if self.search_entry.get() == "예시: '작년 여름 부산에서 친구들과 고기'" else None)
        self.search_entry.pack(side="left", fill="x", expand=True, padx=10)
        self.search_entry.bind("<Return>", lambda e: self.execute_context_search())

        search_btn = tk.Button(search_frame, text="검색", font=("Arial", 9, "bold"), bg="#3b82f6", fg="white", relief="flat", command=self.execute_context_search)
        search_btn.pack(side="right", padx=5)

        self.toolbar = tk.Frame(self.header, bg="#eff6ff")
        self.selection_label = tk.Label(self.toolbar, text="0장 선택됨", font=("Arial", 10, "bold"), bg="#eff6ff", fg="#1d4ed8")
        self.selection_label.pack(side="left", padx=10)
        
        delete_btn = tk.Button(self.toolbar, text="선택 정리", bg="#ef4444", fg="white", font=("Arial", 9, "bold"), command=self.delete_selected, relief="flat", padx=10)
        delete_btn.pack(side="right", padx=5, pady=5)

    def create_body(self):
        body_frame = tk.Frame(self.root, bg="#f3f4f6")
        body_frame.pack(fill="both", expand=True, padx=20, pady=20)

        sidebar = tk.Frame(body_frame, bg="white", width=160, bd=1, relief="solid", highlightthickness=0)
        sidebar.configure(highlightbackground="#e5e7eb")
        sidebar.pack(side="left", fill="y")
        sidebar.pack_propagate(False)

        sidebar_title = tk.Label(sidebar, text="카테고리", font=("Arial", 9, "bold"), bg="white", fg="#6b7280")
        sidebar_title.pack(anchor="w", padx=15, pady=(15, 10))

        categories = ["전체", "풍경", "여행", "자연", "음식", "추상"]
        for cat in categories:
            btn = tk.Button(sidebar, text=cat, font=("Arial", 10), bg="white", fg="#374151", relief="flat", anchor="w", padx=15, pady=5)
            btn.pack(fill="x", padx=5)
            btn.bind("<Button-1>", lambda e, c=cat: self.filter_category(c))

        self.grid_container = tk.Frame(body_frame, bg="#f3f4f6")
        self.grid_container.pack(side="right", fill="both", expand=True, padx=(20, 0))

    def execute_context_search(self):
        query = self.search_entry.get().strip()
        if query == "예시: '작년 여름 부산에서 친구들과 고기'":
            query = ""
        self.search_query = query
        self.render_photos()

    def render_photos(self):
        for widget in self.grid_container.winfo_children():
            widget.destroy()
        self.image_references.clear()

        filtered = []
        search_words = self.search_query.split()

        for photo in self.photos:
            if self.selected_category != "전체" and photo["category"] != self.selected_category:
                continue
            
            if search_words:
                match = True
                for word in search_words:
                    if not (word in photo["date"] or word in photo["location"] or word in photo["tags"] or word in photo["category"]):
                        match = False
                        break
                if not match:
                    continue

            filtered.append(photo)

        status_text = f"전체 목록 ({len(filtered)}장)" if not self.search_query else f"'{self.search_query}' 검색 결과 ({len(filtered)}장)"
        status_label = tk.Label(self.grid_container, text=status_text, font=("Arial", 10, "bold"), bg="#f3f4f6", fg="#374151")
        status_label.grid(row=0, column=0, columnspan=4, sticky="w", pady=(0, 10))

        if not filtered:
            empty_label = tk.Label(self.grid_container, text="검색 결과 조건과 일치하는 사진이 없습니다.\n다른 문맥으로 검색해 보세요.", font=("Arial", 11), bg="#f3f4f6", fg="#9ca3af")
            empty_label.grid(row=1, column=0, columnspan=4, pady=50, sticky="nsew")
            return

        columns = 4
        for index, photo in enumerate(filtered):
            grid_row = (index // columns) + 1
            grid_col = index % columns

            border_color = "#3b82f6" if photo["selected"] else "#e5e7eb"
            card = tk.Frame(self.grid_container, bg="white", bd=2, relief="solid", highlightthickness=0)
            card.configure(highlightbackground=border_color)
            card.grid(row=grid_row, column=grid_col, padx=8, pady=8, sticky="nsew")

            img = Image.new("RGB", (160, 130), color=photo["color"])
            draw = ImageDraw.Draw(img)
            draw.rectangle([0, 95, 160, 130], fill="#1f2937")
            
            photo_img = ImageTk.PhotoImage(img)
            self.image_references.append(photo_img)

            img_label = tk.Label(card, image=photo_img, bg="white")
            img_label.pack(fill="both", expand=True)

            meta_text = f"{photo['location']}\n{photo['date']}"
            meta_label = tk.Label(card, text=meta_text, font=("Arial", 8), bg="#1f2937", fg="white", justify="left")
            meta_label.place(x=5, y=97, width=150)

            img_label.bind("<Button-1>", lambda e, pid=photo["id"]: self.toggle_select(pid))
            meta_label.bind("<Button-1>", lambda e, pid=photo["id"]: self.toggle_select(pid))

        for i in range(columns):
            self.grid_container.columnconfigure(i, weight=1)

    def toggle_select(self, photo_id):
        for photo in self.photos:
            if photo["id"] == photo_id:
                photo["selected"] = not photo["selected"]
        self.update_toolbar()
        self.render_photos()

    def filter_category(self, category):
        self.selected_category = category
        self.render_photos()

    def update_toolbar(self):
        selected_count = sum(1 for p in self.photos if p["selected"])
        if selected_count > 0:
            self.selection_label.config(text=f"{selected_count}장 선택됨")
            self.toolbar.pack(side="right", padx=20, pady=10)
        else:
            self.toolbar.pack_forget()

    def delete_selected(self):
        selected_count = sum(1 for p in self.photos if p["selected"])
        if messagebox.askyesno("정리 확인", f"선택한 {selected_count}장의 사진을 정리하시겠습니까?"):
            self.photos = [p for p in self.photos if not p["selected"]]
            self.update_toolbar()
            self.render_photos()

if __name__ == "__main__":
    root = tk.Tk()
    app = SmartPhotoOrganizerApp(root)
    root.mainloop()
