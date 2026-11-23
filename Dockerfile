# ===========================================================================
#  FocusPet — Docker image (ใช้กับ Fly.io หรือเครื่องที่รัน Docker ก็ได้)
# ===========================================================================
#
#  ปักหมุดเวอร์ชันไว้ที่ 22.11 เพราะโมดูล node:sqlite ที่โปรเจกต์นี้ใช้
#  ต้องการ Node 22.5 ขึ้นไป — ห้ามถอยไปใช้ node:20-alpine หรือ node:18-alpine
#  (อัปเวอร์ชันขึ้นได้ แต่อย่าลดลง และอย่าใช้แท็กลอย ๆ อย่าง node:22-alpine
#   เพื่อให้ build ซ้ำได้ผลเหมือนเดิมทุกครั้ง)
#
#  สร้างและทดสอบบนเครื่องตัวเอง:
#    docker build -t focuspet .
#    docker volume create focuspet-data
#    docker run --rm -p 3000:3000 -v focuspet-data:/data focuspet node scripts/seed.js
#    docker run -d --name focuspet -p 3000:3000 -v focuspet-data:/data focuspet
#    curl -s http://127.0.0.1:3000/healthz        # ต้องได้ {"ok":true}
#    docker logs -f focuspet
# ===========================================================================
FROM node:22.11-alpine

# su-exec ใช้ลดสิทธิ์จาก root → node หลังตั้งสิทธิ์โฟลเดอร์ข้อมูลเสร็จ
# tzdata ให้เขตเวลา Asia/Bangkok ใช้งานได้จริงในคอนเทนเนอร์
RUN apk add --no-cache su-exec tzdata

WORKDIR /app

# ---- ชั้น dependency แยกจากชั้นโค้ด เพื่อให้ cache ทำงาน -------------------
# โปรเจกต์นี้ไม่มี dependency ฝั่งเซิร์ฟเวอร์เลย (node:http + node:sqlite ล้วน)
# แพ็กเกจที่อยู่ใน package.json ทั้งหมดเป็นของ Capacitor ซึ่งใช้เฉพาะตอน build แอป Android
# --omit=dev ตัด @capacitor/cli ออก ส่วนที่เหลือถูกติดตั้งแต่ไม่ถูกเรียกใช้ตอนรันเซิร์ฟเวอร์
# --ignore-scripts กัน postinstall ของแพ็กเกจเหล่านั้นไม่ให้ไปแตะโฟลเดอร์ android/ (ซึ่งไม่ได้ copy มา)
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

# ---- โค้ดจริง (ไฟล์ที่ไม่จำเป็นถูกกันไว้ใน .dockerignore แล้ว) --------------
COPY server ./server
COPY public ./public
COPY scripts ./scripts

# ---- ค่าตั้งต้นของระบบ -----------------------------------------------------
ENV NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0 \
    DB_PATH=/data/app.db \
    BACKUP_DIR=/data/backups \
    BACKUP_KEEP_DAYS=14 \
    TZ_OFFSET_MINUTES=420 \
    TZ=Asia/Bangkok \
    LOG_REQUESTS=0 \
    TRUST_PROXY=1

# ---- โฟลเดอร์ข้อมูลถาวร ----------------------------------------------------
# ทุกอย่างนอก /data จะหายเมื่อสร้างคอนเทนเนอร์ใหม่ ฐานข้อมูลกับไฟล์สำรองจึงต้องอยู่ในนี้
RUN mkdir -p /data/backups && chown -R node:node /data
VOLUME /data

# ---- entrypoint: ตั้งสิทธิ์ /data แล้วลดสิทธิ์เป็นผู้ใช้ node ---------------
# จำเป็นเพราะ volume ที่เพิ่ง mount ครั้งแรก (เช่นของ Fly.io) เป็นของ root
# คอนเทนเนอร์เริ่มด้วย root เพียงเสี้ยววินาทีเพื่อ chown แล้ว exec เป็น node ทันที
# กระบวนการเซิร์ฟเวอร์จริงจึง "ไม่ได้" รันด้วย root
RUN printf '%s\n' \
  '#!/bin/sh' \
  'set -e' \
  '# ถ้ายังเป็น root ให้ยกสิทธิ์โฟลเดอร์ข้อมูลให้ผู้ใช้ node ก่อนลดสิทธิ์ตัวเอง' \
  'if [ "$(id -u)" = "0" ]; then' \
  '  mkdir -p "$(dirname "$DB_PATH")" "$BACKUP_DIR"' \
  '  chown -R node:node "$(dirname "$DB_PATH")" "$BACKUP_DIR" 2>/dev/null || true' \
  '  exec su-exec node "$@"' \
  'fi' \
  'exec "$@"' \
  > /usr/local/bin/focuspet-entrypoint.sh \
  && chmod +x /usr/local/bin/focuspet-entrypoint.sh

# ---- ตรวจสุขภาพ ------------------------------------------------------------
# ใช้ fetch ที่มีมาในตัว Node 22 จึงไม่ต้องลง curl เพิ่ม
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

EXPOSE 3000

ENTRYPOINT ["/usr/local/bin/focuspet-entrypoint.sh"]
# server/index.js ดักสัญญาณ SIGTERM เพื่อปิดฐานข้อมูลให้เรียบร้อยอยู่แล้ว
CMD ["node", "server/index.js"]
