# SQLdaily

Her gün bir MS SQL Server / T-SQL genel kültür sorusu soran, çoktan seçmeli yarışma sitesi.

## Özellikler

- **Kayıt:** yalnızca kullanıcı adı (3-20 karakter; harf, rakam, `.`, `_`, `-`). Her kullanıcı adı tektir; büyük/küçük harf ve ı/i farkı yok sayılır. E-posta, şifre ve giriş ekranı yoktur.
  - Aynı IP adresi + aynı platformdan (işletim sistemi + tarayıcı, ör. `Windows · Chrome`) ikinci yarışmacı kaydolamaz (`BLOCK_DUPLICATE_DEVICE=0` ile kapatılabilir). Tarayıcı sürümü hesaba katılmaz, böylece güncellemeler cihazı "yeni" yapmaz.
  - Oturum 400 günlük bir çerezde tutulur ve her ziyarette yenilenir. Tarayıcı verileri silinmedikçe kayıt ekranı tekrar görünmez.
  - Çerezini silen kullanıcı aynı cihazdan **aynı kullanıcı adıyla** tekrar girerse kendi hesabına (puanlarıyla) geri döner.
- **Günün sorusu:** her gün (Europe/Istanbul saatiyle 00:00'da) herkese aynı soru gelir. Soru bankası bitene kadar sorular tekrar etmez.
- **Süre ölçümü sunucuda yapılır:** "Soruyu göster" düğmesine basıldığı an kaydedilir, cevap anına kadar geçen süre hesaplanır. Sayfayı yenilemek süreyi sıfırlamaz. Her gün tek cevap hakkı vardır.
- **Puan:** doğru cevap 100 puan + hız bonusu (ilk 5 dakika içinde 100'den 0'a doğrusal azalır). Yanlış cevap 0 puan.
- **Sıralama:** günlük, haftalık (Pazartesi–Pazar), aylık, yıllık ve tüm zamanlar. Geçmiş dönemlere ‹ › ile bakılabilir.
  Eşitlikte: doğru sayısı, sonra toplam süre, sonra ilk cevap zamanı.
- **Sıralama adları:** herkes kullanıcı adıyla, maskesiz görünür. Eski sürümde ad-soyadla kaydolan kullanıcılardan ilk girişte bir kez kullanıcı adı seçmeleri istenir; seçene kadar sıralamada maskeli (`M***** D****`) görünürler.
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
npm run test:coverage   # testler + kapsam raporu (satır/dal %80 altındaysa başarısız)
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
| `BLOCK_DUPLICATE_DEVICE` | `1` | Aynı IP + platformdan ikinci kaydı engelle |
| `TRUST_PROXY` | `0` | Nginx, Cloudflare, Render gibi bir ters vekil arkasındaysanız `1` yapın; gerçek IP `X-Forwarded-For` başlığından alınır |
| `SECURE_COOKIES` | `0` | HTTPS üzerinden yayındaysanız `1` yapın |
| `BASE_POINTS` | `100` | Doğru cevap puanı |
| `MAX_SPEED_BONUS` | `100` | En yüksek hız bonusu |
| `BONUS_WINDOW_SEC` | `300` | Hız bonusunun sıfıra indiği süre (saniye) |

> **Önemli:** Bir vekil arkasında `TRUST_PROXY=1` yapılmazsa tüm kullanıcılar vekilin IP'siyle görünür ve ilk kayıttan sonra kimse kayıt olamaz. Vekil yokken `TRUST_PROXY=1` yapılırsa da IP başlığı taklit edilebilir.

## Cihaz engeli hakkında

Aynı ev, ofis veya okul ağındaki kişiler genellikle aynı genel IP adresini paylaşır. Bu kişiler farklı işletim sistemi ya da tarayıcı kullanıyorsa kaydolabilir. Aynı ağda aynı tarayıcıyı kullanan iki kişi ise (ör. ofiste iki Windows · Chrome) kaydolamaz. Öte yandan başka bir tarayıcı, VPN veya mobil veri ile kural aşılabilir. Şifre olmadığı için aynı cihazdan birinin adını yazan kişi o hesaba girebilir; bu, girişsiz bir tasarımın bilinen ödünüdür.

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

- Hesabı başka cihaza taşımak için tek kullanımlık kurtarma kodu.
- Telefon numarasını SMS ile doğrulama.
