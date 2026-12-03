# SQLdaily

Her gün bir MS SQL Server / T-SQL genel kültür sorusu soran, çoktan seçmeli yarışma sitesi.

## Özellikler

- **Kayıt:** ad, soyad, telefon, e-posta ve şifre ile.
  - Aynı e-posta ile ikinci hesap açılamaz.
  - Aynı IP adresinden ikinci hesap açılamaz (`BLOCK_DUPLICATE_IP=0` ile kapatılabilir).
  - Aynı ad + soyad + telefon numarasıyla ikinci hesap açılamaz (büyük/küçük harf, boşluk, `+90`/`0` farkları yok sayılır).
- **Günün sorusu:** her gün (Europe/Istanbul saatiyle 00:00'da) herkese aynı soru gelir. Soru bankası bitene kadar sorular tekrar etmez.
- **Süre ölçümü sunucuda yapılır:** "Soruyu göster" düğmesine basıldığı an kaydedilir, cevap anına kadar geçen süre hesaplanır. Sayfayı yenilemek süreyi sıfırlamaz. Her gün tek cevap hakkı vardır.
- **Puan:** doğru cevap 100 puan + hız bonusu (ilk 5 dakika içinde 100'den 0'a doğrusal azalır). Yanlış cevap 0 puan.
- **Sıralama:** günlük, haftalık (Pazartesi–Pazar), aylık, yıllık ve tüm zamanlar. Geçmiş dönemlere ‹ › ile bakılabilir.
  Eşitlikte: doğru sayısı, sonra toplam süre, sonra ilk cevap zamanı.
- **Gizlilik:** diğer yarışmacıların adları maskelenir (`M***** D****`); kullanıcı kendi adını ve sırasını açık görür.
- **Yönetim sayfası (`/admin`):** soru ekleme, ileri bir güne soru planlama, soru bankasını ve kullanıldığı günleri görme.
- 93 soruluk Türkçe başlangıç soru bankası (`src/questions.js`).

## Çalıştırma

Node.js 22.13 veya üzeri gerekir.

- `DATABASE_URL` tanımlıysa veriler **PostgreSQL**'de tutulur (ör. Neon). Yayın ortamında bu önerilir.
- Tanımlı değilse Node'un yerleşik SQLite modülüyle yerel bir dosya kullanılır (geliştirme için pratik).

```bash
npm install
npm start            # http://localhost:3000
npm test             # testler (SQLite)
TEST_DATABASE_URL=postgres://... npm test   # testler (PostgreSQL; tabloları siler!)
```

Docker ile:

```bash
docker build -t sqldaily .
docker run -d -p 3000:3000 -v sqldaily-data:/data -e ADMIN_TOKEN=uzun-gizli-bir-deger sqldaily
```

## Render (ücretsiz plan) + Neon

Render'ın ücretsiz planında dosya sistemi geçicidir: servis uyuduğunda, yeniden başladığında veya yeni sürüm yüklendiğinde yerel SQLite dosyası silinir. Bu yüzden verileri Neon'da tutun:

1. https://neon.com adresinde ücretsiz bir proje açın (bölge olarak Frankfurt seçilebilir).
2. Proje panelindeki **Connect** düğmesinden bağlantı adresini kopyalayın (`postgresql://...neon.tech/neondb?sslmode=require`).
3. Render'da servisin **Environment** sekmesine `DATABASE_URL` adıyla bu adresi ekleyin ve kaydedin. Render servisi yeniden başlatır.
4. Render loglarında `veritabanı: PostgreSQL` yazısını görmelisiniz. Tablolar ve soru bankası ilk açılışta otomatik oluşturulur.

Ücretsiz Render servisi 15 dakika istek almazsa uyur ve ilk istekte yaklaşık 1 dakikada uyanır. Günün sorusu her istekte o anki saate göre seçildiği için 00:00 geçişi bundan etkilenmez. Süre "Soruyu göster"e basıldığında başladığından uyanma süresi puanı etkilemez.

## Ayarlar (ortam değişkenleri)

| Değişken | Varsayılan | Açıklama |
|---|---|---|
| `PORT` | `3000` | Dinlenecek port |
| `DATABASE_URL` | (boş) | PostgreSQL bağlantı adresi (Neon: `postgresql://...?sslmode=require`) |
| `DB_FILE` | `data/sqldaily.db` | `DATABASE_URL` yoksa kullanılan SQLite dosyası |
| `QUIZ_TZ` | `Europe/Istanbul` | Günün başladığı saat dilimi |
| `ADMIN_TOKEN` | (boş) | `/admin` sayfası için anahtar; boşsa yönetim kapalıdır |
| `BLOCK_DUPLICATE_IP` | `1` | Aynı IP'den ikinci kaydı engelle |
| `TRUST_PROXY` | `0` | Nginx, Cloudflare, Render gibi bir ters vekil arkasındaysanız `1` yapın; gerçek IP `X-Forwarded-For` başlığından alınır |
| `SECURE_COOKIES` | `0` | HTTPS üzerinden yayındaysanız `1` yapın |
| `BASE_POINTS` | `100` | Doğru cevap puanı |
| `MAX_SPEED_BONUS` | `100` | En yüksek hız bonusu |
| `BONUS_WINDOW_SEC` | `300` | Hız bonusunun sıfıra indiği süre (saniye) |

> **Önemli:** Bir vekil arkasında `TRUST_PROXY=1` yapılmazsa tüm kullanıcılar vekilin IP'siyle görünür ve ilk kayıttan sonra kimse kayıt olamaz. Vekil yokken `TRUST_PROXY=1` yapılırsa da IP başlığı taklit edilebilir.

## IP engeli hakkında

Aynı ev, ofis, okul ya da mobil operatör ağındaki (CGNAT) kişiler genellikle aynı genel IP adresini paylaşır. Bu yüzden IP engeli, gerçek farklı kişilerin kayıt olmasını da engelleyebilir. Öte yandan VPN veya mobil veri ile kolayca aşılabilir. Bu yüzden ayar olarak bırakıldı; gerekirse `BLOCK_DUPLICATE_IP=0` ile kapatılabilir. Kural yalnızca **kayıt** anında uygulanır; giriş her IP'den yapılabilir.

## Proje yapısı

```
src/server.js     HTTP sunucusu, API ve kurallar
src/db.js         PostgreSQL / SQLite bağlantısı, şema ve soru bankasının yüklenmesi
src/periods.js    gün / hafta / ay / yıl aralıkları
src/questions.js  soru bankası
public/           arayüz (index.html, app.js, style.css, admin.html)
test/             node:test ile testler
```

## Olası geliştirmeler

- E-posta doğrulama bağlantısı (gerçek bir e-posta adresini kanıtlamak için) ve şifre sıfırlama.
- Telefon numarasını SMS ile doğrulama.
