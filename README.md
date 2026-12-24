<p align="center">
  <img src="assets/icon.png" alt="HKN-ScanTN Logo" width="136" height="136">
</p>

<h1 align="center">HKN-ScanTN — Chấm thi Trắc nghiệm AI (v3.3.12)</h1>

<p align="center">
  <b>Camera 4 góc chụp ngay lần 1 · Đồng bộ Họ tên &amp; Mã SV 2 màn hình · Lọc dấu chấm đọc SBD · Chạy song song không lag</b><br>
  Phát triển bởi <b>Huỳnh Khánh Nhi</b>
</p>

<p align="center">
  🌐 Dùng ngay bản Web / PWA: <a href="https://huynhkhanhnhi.github.io/HKN-ScanTN/"><b>huynhkhanhnhi.github.io/HKN-ScanTN</b></a>
</p>

---

## 📦 Tải & Cài đặt HKN-ScanTN (Version 3.3.12)

| STT | Nền tảng | Liên kết tải phiên bản mới nhất |
|-----|----------|----------------------------------|
| 1 | 🪟 Windows 10 / 11 (`.msi`) | <a href="https://github.com/huynhkhanhnhi/HKN-ScanTN/releases/latest/download/HKN-ScanTN.msi"><b>Tải HKN-ScanTN.msi</b></a> |
| 2 | 🌐 Web / Điện thoại (PWA) | <a href="https://huynhkhanhnhi.github.io/HKN-ScanTN/"><b>Mở HKN-ScanTN Online</b></a> → Chọn <i>Cài đặt ứng dụng / Thêm vào màn hình chính</i> |

---

## ✨ Nâng cấp nổi bật bản v3.3.12

0. **Nút `🔍 Kiểm tra Key` 1 chạm ngay trong mục Cài đặt:** Kiểm tra tức thì kết nối Gemini Vision API Key (hiện tên mô hình phản hồi, tốc độ ms và tự động lưu khi hợp lệ; báo rõ nguyên nhân tiếng Việt nếu gặp lỗi `400/401/403/404/429` hoặc lỗi mạng).
1. **Camera 4 góc siêu nhạy — Tự chụp & quét ngay lần khớp đầu tiên (không phải rà lại lần 2):**
   - Nâng độ phân giải dò góc lên `560px` (chu kỳ `105ms`, bắt được cả mốc sát mép giấy) và mở rộng 4 khung vuông sáng ở 4 góc kèm khoảng thoáng phía trên để chụp trọn phần Họ tên + SBD.
   - Ngay khi 4 ô vuông đen lọt vào 4 khung sáng **lần 1**, hệ thống lập tức phát tín hiệu xanh, tự chụp, tắt Camera, nắn phẳng và chấm ngay lập tức (hỗ trợ cả suy luận góc 4 khi 1 góc bị bóng tay).
2. **Nâng cấp đọc SBD/Họ tên & Đồng bộ tức thì cả màn hình `Xem nâng cao` (Ảnh 1) lẫn `Kết quả` (Ảnh 2):**
   - Bổ sung bộ xóa dấu chấm dòng kẻ `...........` (`removeTinyPrinterDots`) và chạy lượt đọc riêng chữ số (`0–9`, `PSM 7`) trên **cả ảnh xám (bút đen/xanh đen) lẫn lớp tách mực màu (bút xanh/tím)** rồi ánh xạ ngay sang Danh sách lớp.
   - Sửa lỗi cắt cụt chữ `(Chưa nhận SB...` trong `Xem nâng cao`, hiển thị trạng thái đọc trực tiếp và đồng bộ cùng lúc dữ liệu Họ tên / Mã SV vào cả 2 màn hình kèm thanh chọn nhanh 1 chạm.
   - Ưu tiên nhận đúng **`Mẫu Trung Cấp Công nghệ và Du Lịch`** thay vì nhảy nhầm sang mẫu TNMaker khi phiếu không có lưới tô tròn SBD.
3. **Bảo toàn 100% tính năng ổn định & cấu trúc GitHub chuẩn:**
   - Bộ lọc chống chữ rác, ánh xạ khép kín Danh sách lớp (`< 45 KB`), xử lý song song Web Workers (`js/worker-pool.js`) + đọc trước `N+1, N+2`, bảo lưu phiếu khi bấm `Bỏ qua ▶`, mặc định `Phiếu đầy đủ`, giao diện mobile gọn gàng và tự động xuất `HKN-ScanTN.msi`.

---

## 📸 Hướng dẫn cập nhật lên GitHub & xuất tệp `HKN-ScanTN.msi`

<p align="center">
  <img src="assets/Buoc1_Tao_Repository_GitHub.png" alt="Bước 1: Tạo Repository GitHub" width="760">
  <img src="assets/Buoc2_Day_Code_GitHub_Desktop.png" alt="Bước 2: Đẩy mã nguồn bằng GitHub Desktop" width="760">
  <img src="assets/Buoc3_Bat_Web_GitHub_Pages.png" alt="Bước 3: Bật Web GitHub Pages" width="760">
  <img src="assets/Buoc4_Xuat_File_HKN-ScanTN_MSI.png" alt="Bước 4: Xuất file HKN-ScanTN.msi" width="760">
</p>

---

<p align="center"><strong>Bản quyền © 2026 Huỳnh Khánh Nhi — Mã nguồn mở MIT</strong></p>
