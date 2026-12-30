# Changelog

The release notes of the versions up to 0.0.77. Later versions have theirs on the
[releases page](https://github.com/therwn/renviel/releases) and in the
[docs](https://docs.renviel.com/changelog).

## 0.0.77 (2026-12-30)

- **Quotes and dashes stay as typed on macOS.** The Mac turned straight quotes into curly ones and two hyphens into a long dash, which could change a command in your message. It no longer does.
- **Grok Build's answers are its own.** What a subagent writes while it works no longer runs into the answer. In the modes that don't ask, one that works in the background still can.

## 0.0.76 (2026-12-28)

- **MCP servers in the message box.** Open + and then MCP servers to switch one on or off for the account you are using, search the directory, or add a well-known one. A change counts from the next message.
- **Servers that lack a key wait.** A server from the directory that needs a key isn't started until you add it, so it no longer holds up your messages.
- **Several remote MCP servers at once.** Servers such as Notion and Linear could break each other when they started together. They no longer do.
- **Exa without a key.** Exa's web search can now be added without a key, at a free rate limit. If you added it with your key, it stays as it is.
- **Atlassian's new address.** Customize → MCP servers offers an Update for it. You sign in once more after that.
- **Skills and plugins checked again.** 44 skills have a newer version to update to. A few that no longer work or were retired are out of Discover, and the ones you have stay until you remove them.
- **Claude Code's own parts.** They no longer show up as plugins you installed.
- **One eye in password fields on Windows.** There were two.

## 0.0.75 (2026-12-28)

- **OpenCode, GitHub Copilot and Grok Build ask first.** In Ask mode a card in the chat shows the command or the file change, and you allow it once, allow it for the session, or deny it. OpenCode asks where its own rules say so.
- **New permission modes.** GitHub Copilot and Grok Build can work read only. Grok Build also has Accept edits: file edits in the folder run, and most commands ask.
- **Answers as they are written.** GitHub Copilot and Grok Build now show their text while they write it.
- **Codex's Persistent effort.** It keeps working for up to a day and can use up your plan's limit, so it is off. Turn on Offer Persistent in Settings → Advanced, then pick it in the Effort menu of a model that has it.
- **Grok Build's plan limit.** The Usage page and the tray show how much of it is used.
- **Claude Code.** When a step is refused, the chat says which one. A review of your changes can also list minor findings.
- **OpenCode reads your message as you typed it.** Quotes in a message no longer reach it changed.
- **Grok Build asks even if its own settings approve everything.** Only Full access runs every step without a question.

## 0.0.74 (2026-12-27)

- **Changes panel.** The added and removed line counts at the top no longer run under the buttons when the panel is narrow.
- **Usage counts.** Restarting or updating Renviel no longer counts the same app twice. The switch for the anonymous usage counts is gone from Settings. If you had turned them off, they stay off. The [privacy policy](https://renviel.com/privacy) says what is counted.

## 0.0.73 (2026-12-25)

- **Pictures from the account you pick.** Whichever agent you talk to can ask for a picture. A card in the chat shows the description, and you choose which of your Codex or Antigravity accounts makes it. To ask for one yourself, choose Make a picture in the + menu.
- **A real picture viewer.** Click a picture in the chat to open it over the whole window. Zoom in and move around, go through the other pictures, copy, save or find the file, or put it in your message to ask for a change.
- **See what fills the context.** For Claude accounts, the context ring now lists what takes up the space: messages, tools, memory files, skills and more.
- **One short menu for the model and the effort.** The models of your account come first, and More models lists the rest with a search that also finds accounts by name.
- **Renviel is in English for now.**

## 0.0.72 (2026-12-25)

- **The new version of Grok Build.** Add account now sets up the new version. If you have an earlier one, Settings → Models has a button that switches it. Renviel never switches by itself, because you sign in to your Grok Build accounts again afterwards. Your chats stay.
- **Cursor is no longer a separate account type.** Its maker merged it into Grok Build, so add it as a Grok Build account. Your old Cursor chats still open, and you can continue them with another account.
- **Clearer words when there is no internet.** On Windows, a failed install or update now says to check your connection.
- **The marks beside a long chat are tidier.** They sit closer together and no longer touch the messages.
- **Charts in the chat are no longer cut off** when they have a fixed height.
- **Open in finds the Grok Build desktop app.**

<details>
<summary>Türkçe</summary>

- **Grok Build'in yeni sürümü.** Hesap ekle artık yeni sürümü kuruyor. Bilgisayarınızda daha eski bir sürüm varsa Ayarlar → Modeller'deki düğmeyle geçebilirsiniz. Renviel kendiliğinden geçmez, çünkü geçişten sonra Grok Build hesaplarınıza yeniden giriş yapmanız gerekir. Sohbetleriniz kalır.
- **Cursor artık ayrı bir hesap türü değil.** Üreticisi onu Grok Build ile birleştirdi, bu yüzden Grok Build hesabı olarak ekleyin. Eski Cursor sohbetleriniz açılır ve başka bir hesapla sürdürebilirsiniz.
- **İnternet yokken daha açık bir mesaj.** Windows'ta başarısız olan kurulum ya da güncelleme artık bağlantınızı kontrol etmenizi söylüyor.
- **Uzun sohbetlerin yanındaki işaretler daha düzenli.** Birbirlerine daha yakınlar ve mesajlara değmiyorlar.
- **Sohbetteki grafikler artık kesilmiyor**; sorun, yüksekliği sabit olan grafiklerdeydi.
- **"Şurada aç" menüsü Grok Build masaüstü uygulamasını buluyor.**

</details>

## 0.0.71 (2026-12-25)

- **The new version of Grok Build is supported.** Renviel now runs it beside the earlier one. This is new and not yet tried on Windows, so please report anything that doesn't work. After you switch to it, sign in to the account again: its sign-in page is Cursor's, and you choose "Continue with Grok" there.
- **Grok is now called Grok Build.** Its maker renamed it, so the app uses the new name.
- **No more keychain window from an old Cursor CLI.** An old version could make macOS say that a keychain cannot be found. Renviel no longer uses such a version and offers to install the current one.
- **See a visual's code.** A button on a visual in the chat opens its code in the right panel.
- **Cursor and Grok Build count as one provider at a usage limit.** They belong to the same company, so when one reaches its limit, the other is not offered. A workflow or a comparison can't use both either.
- **OpenCode says why it stopped.** In Ask mode it can't ask in Renviel and ends the turn at a step that needs approval. The chat now names that step and the mode that allows it.

<details>
<summary>Türkçe</summary>

- **Grok Build'in yeni sürümü destekleniyor.** Renviel artık yeni sürümü de öncekinin yanında çalıştırıyor. Destek yeni ve Windows'ta henüz denenmedi; bir sorun görürseniz bildirin. Yeni sürüme geçtikten sonra hesaba yeniden giriş yapın: giriş sayfası Cursor'ındır, orada "Continue with Grok" seçeneğini seçin.
- **Grok'un adı artık Grok Build.** Üreticisi adını değiştirdi, uygulama da yeni adı kullanıyor.
- **Eski Cursor CLI'ı artık anahtar zinciri penceresi açtırmaz.** Eski bir sürüm, macOS'in anahtar zincirinin bulunamadığını söylemesine yol açabiliyordu. Renviel böyle bir sürümü artık kullanmaz ve güncel sürümü kurmayı önerir.
- **Bir görselin kodunu görün.** Sohbetteki bir görselin üstündeki düğme, kodunu sağ panelde açar.
- **Kullanım limitinde Cursor ve Grok Build tek sağlayıcı sayılır.** İkisi aynı şirketin olduğu için biri limitine ulaştığında diğeri önerilmez. Bir iş akışı ya da karşılaştırma da ikisini birlikte kullanamaz.
- **OpenCode neden durduğunu söylüyor.** Sor modunda Renviel üzerinden soramadığı için onay gerektiren adımda turu bitirir. Sohbet artık o adımı ve ona izin veren modu gösteriyor.

</details>

## 0.0.70 (2026-12-24)

- **The source code is open.** Renviel's code is on GitHub under the Apache 2.0 license. Settings → About links to it.
- **Plugins on a Windows computer without Git.** The message now says how to install Git there too, not only on a Mac.

<details>
<summary>Türkçe</summary>

- **Kaynak kod açık.** Renviel'in kodu Apache 2.0 lisansıyla GitHub'da. Ayarlar → Hakkında'dan ulaşabilirsiniz.
- **Git olmayan Windows bilgisayarda eklentiler.** İleti artık yalnızca Mac'te değil, Windows'ta da Git'in nasıl kurulacağını söylüyor.

</details>

## 0.0.69 (2026-12-24)

- **Your work is safer on a full disk.** When Renviel can't save, a notice says why and saving is tried again until it works. A session or settings file it can't read is left as it is, and nothing is saved over it.
- **Told when Git is missing.** Undo and the list of changes need Git. Without it, Renviel now says so and shows how to install it.
- **Clearer error messages.** No connection, a full disk or a missing permission is said in your language, with what to do next. The original message stays under it.
- **Dates in the app's language.** Dates and times follow the language you chose in Settings, whatever language your computer uses.
- **The usage count is explained first.** On a new computer, the introduction tells you about the anonymous usage count and has its switch. Nothing is sent until you finish or skip it.

<details>
<summary>Türkçe</summary>

- **Disk dolduğunda çalışmanız güvende.** Renviel kaydedemediğinde nedenini bir bildirimle söyler ve kaydedene kadar yeniden dener. Okuyamadığı oturum ya da ayar dosyasına dokunmaz, üzerine de kaydetmez.
- **Git yoksa haberiniz olur.** Geri alma ve değişiklik listesi için Git gerekir. Git yoksa Renviel bunu artık söyler ve nasıl kurulacağını gösterir.
- **Daha anlaşılır hata iletileri.** Bağlantı yoksa, disk doluysa ya da izin eksikse bunu kendi dilinizde, ne yapacağınızla birlikte okursunuz. Asıl ileti altında durur.
- **Tarihler uygulamanın dilinde.** Tarih ve saatler, bilgisayarınızın dili ne olursa olsun Ayarlar'da seçtiğiniz dili izler.
- **Kullanım sayımı önce anlatılır.** Yeni bir bilgisayarda tanıtım, anonim kullanım sayımını anlatır ve anahtarını gösterir. Tanıtımı bitirene ya da geçene kadar hiçbir şey gönderilmez.

</details>

## 0.0.68 (2026-12-24)

- **A New Year look.** Turn on First snow in Settings, under Appearance: snow falls behind the app and settles on the message box and your avatar. It goes by itself on 1 February.
- **Your avatar tells you who is waiting.** When another session needs your approval or an answer, a small balloon opens beside the avatar. Open the session from it, or choose Later.
- **A calmer start view.** The greeting stands in the middle with your avatar, and one line under it says what needs you.
- **The model's name on the button.** The message box always shows the model in use with its version and effort, such as Opus 5.6 · Medium, from the moment a session opens.

<details>
<summary>Türkçe</summary>

- **Yılbaşı görünümü.** Ayarlar'da, Görünüm altında İlk kar'ı açın: uygulamanın arkasında kar yağar, mesaj kutusunun ve avatarınızın üzerinde birikir. 1 Şubat'ta kendiliğinden kalkar.
- **Kimin beklediğini avatarınız söyler.** Başka bir oturum onayınızı ya da bir cevabınızı beklediğinde avatarın yanında küçük bir balon açılır. Oturumu oradan açın ya da Sonra'yı seçin.
- **Daha sakin karşılama.** Karşılama, avatarınızla birlikte ortada durur; altındaki tek satır sizi neyin beklediğini söyler.
- **Düğmede modelin adı.** Mesaj kutusu, kullanılan modeli sürümü ve eforuyla birlikte gösterir; örneğin Opus 5.6 · Orta. Oturum açılır açılmaz görünür.

</details>

## 0.0.67 (2026-12-24)

- **A simpler Changes panel.** Your files come first, and one button offers the next step: commit, push, open a pull request or merge it.
- **Several repositories.** Each repository in a session has its own short line with its branch and its own button.
- **Pull requests at a glance.** The line shows how the checks went; open it for the details, or add failing checks and review comments to your message.
- **No accidental commits.** A double click on Commit only opens the message box, so you always see the message first.
- **Safer discard.** Discarding changes never touches files behind a linked folder, and Renviel says so when another program holds a file open.
- **Model and effort.** The model's name stands above its effort level, and the warning about the highest level sits under the slider.
- **Quieter session cards.** The card that opens over a session no longer repeats the time its row shows.

<details>
<summary>Türkçe</summary>

- **Daha sade Değişiklikler paneli.** Önce dosyalarınız gelir, tek düğme sıradaki adımı sunar: commit, push, pull request açma ya da birleştirme.
- **Birden çok depo.** Oturumdaki her deponun, dalını ve kendi düğmesini gösteren kısa bir satırı var.
- **Pull request bir bakışta.** Satır kontrollerin sonucunu gösterir; ayrıntılar için açın ya da başarısız kontrolleri ve inceleme yorumlarını mesajınıza ekleyin.
- **Yanlışlıkla commit yok.** Commit'e çift tıklamak yalnızca mesaj kutusunu açar, mesajı her zaman önce görürsünüz.
- **Daha güvenli geri alma.** Değişiklikleri atmak, bağlantılı bir klasörün arkasındaki dosyalara dokunmaz; dosyayı başka bir program kullanıyorsa Renviel bunu söyler.
- **Model ve efor.** Model adı efor seviyesinin üstünde durur, en yüksek seviyenin uyarısı seçicinin altındadır.
- **Daha sakin oturum kartları.** Oturumun üzerinde açılan kart, satırında zaten yazan süreyi tekrarlamaz.

</details>

## 0.0.66 (2026-12-24)

- **Connect an account without a terminal.** Pick a service and sign in on its page or with a key, all in one window. OpenCode and Pi work this way too.
- **Signing in again.** The same window brings a signed-out account back with its chats, and Cancel stops a sign-in at once.
- **OpenCode with ChatGPT.** The first message no longer fails because of a model your plan doesn't include.
- **Clearer Copilot errors.** When your GitHub account has no access to Copilot, the chat says so and opens the right settings page.
- **A shorter + menu.** It holds what goes into your message; Drafts, Panels and More open the rest.
- **A clearer mode menu.** The mode that never asks stands apart in its own colour, and the button shows the mode you chose.
- **Account names and limits.** Each account shows how you signed in, and another person's limits no longer stay on it.
- **Sign-in on Windows.** A cancelled sign-in ends for good, and Pi and OpenCode get enough time to start.

<details>
<summary>Türkçe</summary>

- **Terminal açmadan hesap bağlama.** Servisi seçin, kendi sayfasında ya da bir anahtarla giriş yapın; hepsi tek pencerede. OpenCode ve Pi de artık böyle.
- **Yeniden giriş.** Çıkış yapılmış bir hesap aynı pencereden sohbetleriyle birlikte geri gelir, Vazgeç girişi hemen durdurur.
- **ChatGPT ile OpenCode.** İlk mesaj, planınızda olmayan bir model yüzünden artık hata vermez.
- **Daha açık Copilot hataları.** GitHub hesabınızın Copilot erişimi yoksa sohbet bunu söyler ve doğru ayar sayfasını açar.
- **Daha kısa + menüsü.** Mesajınıza ekleyebilecekleriniz burada; gerisi Taslaklar, Paneller ve Diğer altında.
- **Daha anlaşılır mod menüsü.** Hiç sormadan çalışan mod kendi rengiyle ayrı durur, düğme seçtiğiniz modu gösterir.
- **Hesap adları ve limitler.** Her hesap nasıl giriş yaptığınızı gösterir, başka birinin limitleri artık hesapta kalmaz.
- **Windows'ta giriş.** Vazgeçilen giriş tamamen biter, Pi ve OpenCode'a açılmaları için yeterli süre tanınır.

</details>

## 0.0.65 (2026-12-23)

- **Long messages start on Windows.** A long paste, a handoff to another provider or a commit message for a big change now reaches the CLI however long it is.
- **Undo gives your files back exactly.** Going back in a session restores a file's own line endings, whatever the repository's settings say.
- **The terminal on Windows.** Ctrl+C stops the running command, and a terminal says it has ended when you type exit.
- **The island on Windows.** Turning it on in Settings no longer freezes Renviel.
- **Windows shortcuts and title bar.** F5 and Ctrl+R no longer reload Renviel, Ctrl+P no longer prints it, and the title bar follows the dark theme.
- **Git on Windows.** Stage all works with hundreds of files, and paths longer than 260 characters open.
- **Dev servers on Windows.** A project whose npm script runs a .cmd or .bat file starts too.
- **Smaller fixes.** An update shows without a connected account, dictation says when Windows lacks your language, and approval cards arrive without a wait.

<details>
<summary>Türkçe</summary>

- **Uzun mesajlar Windows'ta başlıyor.** Uzun bir yapıştırma, başka sağlayıcıya geçiş ya da büyük bir değişikliğin commit mesajı artık ne kadar uzun olursa olsun CLI'a ulaşır.
- **Geri alma dosyalarınızı aynen geri verir.** Oturumda geri döndüğünüzde, deponun ayarları ne derse desin dosyanın kendi satır sonları korunur.
- **Windows'ta terminal.** Ctrl+C çalışan komutu durdurur, exit yazdığınızda terminal kapandığını söyler.
- **Windows'ta ada.** Ayarlar'dan açmak artık Renviel'i dondurmaz.
- **Windows kısayolları ve başlık çubuğu.** F5 ve Ctrl+R artık Renviel'i yeniden yüklemez, Ctrl+P yazdırmaz; başlık çubuğu koyu temaya uyar.
- **Windows'ta git.** Tümünü hazırla yüzlerce dosyayla da çalışır, 260 karakterden uzun yollar açılır.
- **Windows'ta geliştirme sunucuları.** npm betiği .cmd ya da .bat dosyası çalıştıran projeler de başlar.
- **Küçük düzeltmeler.** Güncelleme, bağlı hesap yokken de görünür; Windows'ta dilinizin eksik olduğu dikte sırasında söylenir; onay kartları beklemeden gelir.

</details>

## 0.0.64 (2026-12-23)

- **Usage counts have a switch.** Settings → Data turns off the anonymous count of how many people use Renviel, and says what it holds.
- **Sign-in says what went wrong.** A refused code, a full day or a lost connection each have their own message, and a sign-in that ended says so.
- **Your devices stay up to date.** Settings → Renviel account shows the devices of the account you are signed in to, also right after you switch it.
- **Before a session moves.** The question names the provider and the mode the session will run in there.
- **What's new opens with its notes.** It no longer comes up empty after an update.
- **Terms and privacy in your language.** Both open in the language Renviel is in, and the privacy policy says more about what leaves your computer.

<details>
<summary>Türkçe</summary>

- **Kullanım sayıları kapatılabilir.** Ayarlar → Veri bölümünden, Renviel'i kaç kişinin kullandığını gösteren anonim sayımı kapatabilirsiniz; neleri içerdiği de orada yazar.
- **Giriş neyin ters gittiğini söylüyor.** Reddedilen kodun, dolan günlük sınırın ve kopan bağlantının ayrı mesajı var; sona eren oturum da bunu söyler.
- **Cihazlarınız güncel kalır.** Ayarlar → Renviel hesabı, hesap değiştirdikten hemen sonra da giriş yaptığınız hesabın cihazlarını gösterir.
- **Oturum taşınmadan önce.** Soru, oturumun geçeceği sağlayıcıyı ve orada hangi modda çalışacağını yazar.
- **Yenilikler notlarıyla açılır.** Güncellemeden sonra artık boş gelmez.
- **Şartlar ve gizlilik sizin dilinizde.** İkisi de Renviel'in dilinde açılır; gizlilik politikası bilgisayarınızdan nelerin çıktığını daha ayrıntılı anlatır.

</details>

## 0.0.63 (2026-12-22)

- **A smaller message box.** Your text runs across the top, with + under it and the microphone beside Send. Mode, folder, branch and model sit on a quiet line below. The start screen has the same box, microphone included.
- **Quote part of an answer.** Select text in an answer to quote it in your next message or to ask about it on the side.
- **Pull requests on a page of their own.** Open one by its link to see whether it merges, its checks and its files. Questions about it go to an agent in a session that only reads.
- **Every diff on one page.** The Changes panel starts with the changed files. In All diffs, tick them as seen and move between them with J and K.
- **The last turn's result stays in view.** It says how many files changed and what the check said, with Review and Commit… beside it. Finished steps are one line with the time they took.
- **Chats from the terminal.** A project lists the Claude Code and Codex chats started there in the terminal. Click one to go on with it as a session.
- **A calmer session list.** Sessions unused for a week fold into one line, and rows stay in place under the pointer.
- **Fixes.** Esc answers a waiting card instead of stopping the turn, Settings takes the keyboard while it is open, the model picker stays where it opened, and what you type while dictating is kept.

<details>
<summary>Türkçe</summary>

- **Daha küçük mesaj kutusu.** Yazınız üstte boydan boya uzanır; + altında, mikrofon Gönder'in yanındadır. Mod, klasör, dal ve model kutunun altındaki sade satırdadır. Başlangıç ekranında da mikrofonuyla birlikte aynı kutu var.
- **Yanıtın bir bölümünü alıntılayın.** Bir yanıtta metin seçip sonraki mesajınızda alıntılayın ya da onunla ilgili bir yan soru sorun.
- **Pull request'ler kendi sayfasında.** Birini bağlantısıyla açıp birleşip birleşmediğini, denetimlerini ve dosyalarını görün. Onunla ilgili sorular, yalnızca okuyan bir oturumdaki ajana gider.
- **Bütün farklar tek sayfada.** Değişiklikler paneli değişen dosyalarla başlar. Bütün farklar sayfasında dosyaları görüldü diye işaretleyin, J ve K ile aralarında gezinin.
- **Son turun sonucu göz önünde.** Kaç dosyanın değiştiğini ve denetimin ne dediğini yazar; İncele ve Commit… yanındadır. Biten adımlar, ne kadar sürdüğünü söyleyen tek satırdır.
- **Terminaldeki sohbetler.** Bir proje, orada terminalde başlatılan Claude Code ve Codex sohbetlerini listeler. Birine tıklayıp oturum olarak sürdürün.
- **Daha sakin oturum listesi.** Bir haftadır kullanılmayan oturumlar tek satırda toplanır, satırlar imlecin altında yerinde kalır.
- **Düzeltmeler.** Esc turu durdurmak yerine bekleyen kartı yanıtlar, Ayarlar açıkken klavye ona geçer, model seçici açıldığı yerde kalır ve dikte ederken elle yazdığınız silinmez.

</details>

## 0.0.62 (2026-12-22)

- **Copilot's current models.** The model list for Copilot accounts matches what its CLI offers today, with 19 new models. The ones it no longer offers are gone from the list. What you can run depends on your plan.
- **Costs for new models.** Turns with Opus 5.6, Sonnet 5.6, GPT-6.3 Astra and Gemini Helium now have a list price for when the CLI reports no cost itself.
- **Claude's newest models without a live list.** When Claude Code's own list can't be read, Opus 5.6 and Sonnet 5.6 are still offered.

<details>
<summary>Türkçe</summary>

- **Copilot'un güncel modelleri.** Copilot hesaplarının model listesi, CLI'ının bugün sunduğu listeyle aynı oldu; 19 yeni model geldi, artık sunulmayanlar listeden çıktı. Hangilerini çalıştırabileceğiniz planınıza bağlıdır.
- **Yeni modellerin maliyeti.** CLI maliyeti kendisi bildirmediğinde Opus 5.6, Sonnet 5.6, GPT-6.3 Astra ve Gemini Helium turları artık liste fiyatıyla hesaplanır.
- **Canlı liste olmadan da yeni Claude modelleri.** Claude Code'un kendi listesi okunamadığında Opus 5.6 ve Sonnet 5.6 yine sunulur.

</details>

## 0.0.61 (2026-12-22)

- **Quieter cards, dialogs and notifications.** They share one plain surface. Color is left to a small dot beside the status, to warning icons and to the two avatars.
- **The start screen takes files.** Attach, paste or drop files, and use / and @, before a session begins. Folders that were moved or deleted are no longer offered.
- **One row under an answer.** Copy, regenerate and fork sit beside the model, time and tokens. An answer you stopped says so.
- **The chat keeps its room.** The session's side column steps aside while a panel is open on the right. Overview shows both.
- **Running steps say what is happening.** The sidebar, the overview and Tasks say it in your language, and a waiting question is called a question.
- **Claude Code updates itself again.** Copies installed with its own installer were left out of the automatic updates.
- **Smaller fixes.** Forks have an icon in front of their title, a session named after its first message keeps the file name it starts with, and a session's own window shows Antigravity's waiting cards.

<details>
<summary>Türkçe</summary>

- **Daha sade kartlar, pencereler ve bildirimler.** Hepsi aynı düz zeminde durur. Renk yalnızca durumun yanındaki küçük noktada, uyarı ikonlarında ve iki avatarda kalır.
- **Başlangıç ekranı dosya alır.** Oturum başlamadan dosya ekleyin, yapıştırın ya da sürükleyin; / ve @ de kullanın. Taşınmış ya da silinmiş klasörler artık önerilmez.
- **Yanıtın altında tek satır.** Kopyalama, yeniden üretme ve dallandırma; model, süre ve token bilgisiyle yan yana durur. Durdurduğunuz bir yanıt bunu yazar.
- **Sohbete yer kalır.** Sağda bir panel açıkken oturumun yan sütunu gizlenir. Genel bakış ikisini birlikte gösterir.
- **Süren adım ne yaptığını söyler.** Kenar çubuğu, genel bakış ve Görevler bunu sizin dilinizde yazar; bekleyen soru da onay değil, soru olarak geçer.
- **Claude Code yeniden kendini günceller.** Kendi yükleyicisiyle kurulan kopyalar otomatik güncellemelerin dışında kalıyordu.
- **Küçük düzeltmeler.** Dallanan oturumların başlığının önünde bir ikon var, adını ilk mesajından alan oturum baştaki dosya adını korur ve oturumun kendi penceresi Antigravity'nin bekleyen kartlarını da gösterir.

</details>

## 0.0.60 (2026-12-22)

- **The chat stays where you left it.** It keeps following the end when you retry a turn or answer an approval, and a message opened from the command menu, a search or a pin stays in view while pictures above it load.
- **Shortcuts can be recorded with the mouse on a Mac.** Click a shortcut in Settings and press the new keys. Until now the keys went to the app instead.
- **Buttons say what they do.** Questions end in Delete, Remove or Discard changes instead of Continue, and leaving unsaved settings offers Keep editing.
- **Settings in the Mac menu bar.** The Renviel menu opens Settings, and the Help menu opens the documentation and the problem report form.
- **Clearer messages.** A session whose folder was moved or deleted says so and names the folder, and the command menu says it is still searching instead of No results.
- **Smaller fixes.** An MCP value shows as saved right after you save it, notifications no longer cover the Save button in Settings, and numbers, percentages and hours follow the app's language in Turkish.

<details>
<summary>Türkçe</summary>

- **Sohbet bıraktığınız yerde kalır.** Bir turu yeniden denediğinizde ya da bir onayı yanıtladığınızda sonu izlemeyi sürdürür; komut menüsünden, aramadan ya da sabitlenenlerden açtığınız mesaj da üstündeki görseller yüklenirken ekranda kalır.
- **Mac'te kısayollar fareyle kaydedilebilir.** Ayarlar'da bir kısayola tıklayıp yeni tuşlara basın. Şimdiye kadar tuşlar uygulamaya gidiyordu.
- **Düğmeler ne yaptığını söyler.** Sorular Devam et yerine Sil, Kaldır ya da Değişiklikleri at ile biter; kaydedilmemiş ayarlardan çıkarken Düzenlemeye dön seçeneği vardır.
- **Mac menü çubuğunda Ayarlar.** Renviel menüsü Ayarlar'ı, Yardım menüsü belgeleri ve sorun bildirme formunu açar.
- **Daha açık mesajlar.** Klasörü taşınmış ya da silinmiş bir oturum bunu klasörün adıyla söyler; komut menüsü arama sürerken Sonuç yok yerine arandığını yazar.
- **Küçük düzeltmeler.** Bir MCP değeri kaydeder kaydetmez kayıtlı görünür, bildirimler Ayarlar'daki Kaydet düğmesini örtmez; sayılar, yüzdeler ve saatler Türkçede doğru yazılır.

</details>

## 0.0.59 (2026-12-09)

- **MCP keys in the system keychain.** The values your MCP servers need are kept in the macOS Keychain or Windows Credential Manager, not in Renviel's settings file, and moved there by themselves on the first start. An exported settings file brings them back on the same computer.
- **The command menu grows with its results.** Message results that arrive a moment later lengthen the list instead of hiding under its edge, in quick open too.
- **More of Codex in your language.** Goal, review, hook and warning lines from Renviel are translated, while the CLI's own words stay as written.
- **Shortcuts never clash.** An app shortcut and a global hotkey can't share keys in either direction, and an imported settings file can't bring a clash or a saved prompt named like one of Renviel's commands.
- **Smaller fixes.** The menu items macOS adds itself, such as Start Dictation, follow the app's language, and Gemini 2.5 Pro turns are priced at the rate Google now charges for them.

<details>
<summary>Türkçe</summary>

- **MCP anahtarları sistem anahtarlığında.** MCP sunucularınızın ihtiyaç duyduğu değerler Renviel'in ayar dosyasında değil, macOS Anahtar Zinciri'nde ya da Windows Kimlik Bilgisi Yöneticisi'nde tutulur ve ilk açılışta oraya kendiliğinden taşınır. Dışa aktarılan bir ayar dosyası aynı bilgisayarda onları geri getirir.
- **Komut menüsü sonuçlarla birlikte uzar.** Biraz sonra gelen mesaj sonuçları listenin kenarında gizlenmek yerine listeyi uzatır; hızlı açmada da.
- **Codex'in daha fazlası sizin dilinizde.** Renviel'in hedef, inceleme, hook ve uyarı satırları çevrilir, CLI'ın kendi sözleri olduğu gibi kalır.
- **Kısayollar çakışmaz.** Bir uygulama kısayolu ile genel bir kısayol iki yönde de aynı tuşları paylaşamaz; içe aktarılan bir ayar dosyası da çakışma ya da Renviel'in bir komutuyla aynı adı taşıyan kayıtlı istem getiremez.
- **Küçük düzeltmeler.** macOS'un kendi eklediği Dikteyi Başlat gibi menü öğeleri uygulamanın dilini izler; Gemini 2.5 Pro turları Google'ın artık uyguladığı fiyatla hesaplanır.

</details>

## 0.0.58 (2026-12-09)

- **Settings no longer undoes other changes.** Saving Settings keeps what you changed elsewhere while it was open, such as the permission mode or a starred model, and the workspace keys close a page before they act.
- **More of the app in your language.** Renviel's own notices, new session titles, the menu bar and the tray menu follow the app's language.
- **Sessions beside and in their own window match the main one.** They honour the transcript view, your model favourites and the memory setting, and /btw on an account without side questions says why instead of sending a turn.
- **Permission modes say what they do.** The mode descriptions promise only what each CLI can do, Codex's Plan mode asks for a plan, and placeholder models no longer show in the picker.
- **Smaller fixes.** The blocks switch shows in the top bar again, Settings search finds the newer settings, the daily brief tells of a run stopped at its token budget, back and forward work on Turkish and German Mac keyboards, and the command menu keeps the selected row in view.

<details>
<summary>Türkçe</summary>

- **Ayarlar başka değişiklikleri geri almıyor.** Ayarları kaydetmek, sayfa açıkken başka yerde değiştirdiklerinizi (izin modu ya da yıldızlı bir model gibi) korur; çalışma alanı tuşları da iş yapmadan önce açık sayfayı kapatır.
- **Uygulamanın daha fazlası sizin dilinizde.** Renviel'in kendi bildirimleri, yeni oturum başlıkları, menü çubuğu ve tepsi menüsü uygulamanın dilini izler.
- **Yandaki ve ayrı penceredeki oturumlar ana oturumla aynı.** Transkript görünümüne, model favorilerinize ve hafıza ayarına uyarlar; yan sorusu olmayan bir hesapta /btw tur göndermek yerine nedenini söyler.
- **İzin modları ne yaptıklarını söylüyor.** Mod açıklamaları yalnızca CLI'ın yapabildiğini vaat eder, Codex'in Plan modu plan ister ve yer tutucu modeller seçicide görünmez.
- **Küçük düzeltmeler.** Blok sütununun düğmesi üst çubukta yeniden görünür, ayar araması yeni ayarları bulur, günün özeti token bütçesinde durdurulan çalıştırmayı söyler, geri ve ileri Türkçe ve Almanca Mac klavyelerinde çalışır, komut menüsü seçili satırı görünür tutar.

</details>

## 0.0.57 (2026-12-09)

- **A daily brief on the start view.** When you come back, your avatar lists what needs you: sessions waiting on you, scheduled runs that failed or were skipped, pull requests waiting for your review and limits that have reset.
- **Token budgets for scheduled tasks.** Scheduled tasks, workflows and all unattended work can have a token budget per run and per day, and Usage shows what each one used over the last 7 and 30 days.
- **Suggest notes from a session.** From the session's menu, ⌘K or /notes, the agent looks back over the conversation and proposes a few memory notes for you to keep or drop, in a read-only turn where the account allows it.
- **Lighter on memory.** A session's transcript stays on disk until you open it, the background is drawn in a single pass, and the animations rest after they play.
- **Plan mode and visuals fixed.** A Claude account in plan mode can propose notes and draw visuals again, and a visual that resizes or fails now shows what happened.

<details>
<summary>Türkçe</summary>

- **Başlangıç ekranında günün özeti.** Geri döndüğünüzde avatarınız sizi bekleyenleri listeler: yanıt bekleyen oturumlar, başarısız olan ya da atlanan zamanlanmış çalıştırmalar, incelemenizi bekleyen pull request'ler ve sıfırlanan limitler.
- **Zamanlanmış görevlere token bütçesi.** Zamanlanmış görevlere, iş akışlarına ve tüm gözetimsiz işlere çalıştırma başına ve günlük token bütçesi verilebilir; Kullanım her birinin son 7 ve 30 günde ne harcadığını gösterir.
- **Bir oturumdan not önerisi.** Oturum menüsünden, ⌘K'dan ya da /notes ile ajan konuşmaya geri bakar ve tutup bırakacağınız birkaç hafıza notu önerir; hesap izin veriyorsa bunu salt okunur bir turda yapar.
- **Bellekte daha hafif.** Bir oturumun kaydı siz açana kadar diskte kalır, arka plan tek geçişte çizilir ve animasyonlar oynadıktan sonra durur.
- **Plan modu ve görseller düzeldi.** Plan modundaki bir Claude hesabı yeniden not önerebilir ve görsel çizebilir; boyutu değişen ya da hata veren bir görsel ne olduğunu gösterir.

</details>

## 0.0.56 (2026-12-09)

- **Quieter when you're not looking.** Background pictures, the update card and the sign-in dots stop moving while Renviel is hidden or another window is in front, and a still background is drawn once. Less CPU and battery while the app sits idle.
- **Answers start sooner.** The first words of an answer show the moment they arrive, and the step before each turn starts is about three times faster on macOS.
- **Long chats load as you scroll.** Scrolling up near the top of a long chat now brings the earlier messages in on their own, all the way to the first one, without a button press.

<details>
<summary>Türkçe</summary>

- **Bakmadığınızda daha sessiz.** Renviel gizliyken ya da önde başka bir pencere varken arka plan resimleri, güncelleme kartı ve giriş ekranındaki noktalar durur; hareketsiz bir arka plan bir kez çizilir. Uygulama boşta beklerken daha az işlemci ve pil harcar.
- **Cevaplar daha erken başlıyor.** Bir cevabın ilk kelimeleri gelir gelmez görünür; her turdan önceki hazırlık adımı macOS'ta yaklaşık üç kat hızlı.
- **Uzun sohbetler kaydırdıkça yükleniyor.** Uzun bir sohbette yukarı kaydırıp başa yaklaşınca önceki mesajlar kendiliğinden gelir; düğmeye basmadan ilk mesaja kadar gidebilirsiniz.

</details>

## 0.0.55 (2026-12-08)

- **Backgrounds have an on/off switch.** In Settings → Appearance → Backgrounds, "None" is now a switch next to the title. Turning it back on brings back the background you had, and picking a tile turns it on too.
- **Your own picture comes first.** It now takes the first tile, where "None" used to be.

<details>
<summary>Türkçe</summary>

- **Arka planların açma/kapama anahtarı var.** Ayarlar → Görünüm → Arka planlar'da "Yok" artık başlığın yanında bir anahtar. Yeniden açınca önceki arka planınız geri gelir; bir kutucuk seçmek de onu açar.
- **Kendi resminiz ilk sırada.** Artık "Yok"un eski yerinde, ilk kutucukta.

</details>

## 0.0.54 (2026-12-08)

- **The folder menu's account row has its icon.** "Use this account for this folder" on the start view now shows the account icon, and its tick sits on the right like the menu's other choices.

<details>
<summary>Türkçe</summary>

- **Klasör menüsündeki hesap satırının ikonu var.** Başlangıç ekranındaki "Bu klasörde bu hesabı kullan" artık hesap ikonuyla görünüyor; tiki de menüdeki diğer seçimler gibi sağda.

</details>

## 0.0.53 (2026-12-08)

- **No dark box over the notch at launch.** The session island no longer flashes a black box for a moment when Renviel opens, after an update or otherwise.

<details>
<summary>Türkçe</summary>

- **Açılışta çentiğin üstünde siyah kutu yok.** Oturum adası, Renviel açılırken (güncellemeden sonra ya da her zaman) bir anlık siyah bir kutu göstermiyor.

</details>

## 0.0.52 (2026-12-08)

- **Tabs slide when you switch.** Choosing another tab moves the tabs into place and fades the session in, instead of changing in one frame.
- **The front tab fits its title.** A short title no longer leaves a gap before the tab's menu; a long one still stops at the same width.

<details>
<summary>Türkçe</summary>

- **Sekmeler kayarak geçer.** Başka bir sekmeyi seçtiğinizde sekmeler yerine kayar ve oturum solarak gelir; artık tek karede değişmez.
- **Öndeki sekme başlığı kadar geniştir.** Kısa bir başlık artık sekmenin menüsünden önce boşluk bırakmaz; uzun bir başlık yine aynı genişlikte durur.

</details>

## 0.0.51 (2026-12-08)

- **Updates come back in front.** After an update Renviel reopens in front when you were using it, and stays behind when you had moved to another app.
- **What's new waits for you.** It opens once the window is in front, and its parts stop while you are in another app.
- **The notch island stays as it is.** An update no longer shows on the island on macOS.
- **A right-click selects nothing.** Right-clicking a session, a tab or a button opens its menu without selecting the words under the pointer.

<details>
<summary>Türkçe</summary>

- **Güncellemeden sonra öne gelir.** Renviel'i kullanırken güncellediyseniz önde yeniden açılır, başka bir uygulamaya geçtiyseniz arkada kalır.
- **Yenilikler sizi bekler.** Pencere öne geldiğinde açılır, başka bir uygulamadayken bölümleri durur.
- **Çentik adası olduğu gibi kalır.** Güncelleme artık macOS'ta adada görünmez.
- **Sağ tık bir şey seçmez.** Bir oturuma, sekmeye ya da düğmeye sağ tık, imlecin altındaki kelimeleri seçmeden menüsünü açar.

</details>

## 0.0.50 (2026-12-08)

- **One menu for a session.** A row's ⋯, a right-click on a row or a tab, and the chat's title open the same menu; a right-click on the title no longer selects its text.
- **Open in from the menu.** Open a session in a new window or beside the one on screen, or its folder in your editor, a terminal or Finder (File Explorer on Windows).
- **A key for each action.** While the menu is open, the letter beside Pin, Mark as unread, Rename, Fork or Archive runs it, and ⌫ deletes.
- **Snooze is gone.** Sessions you had snoozed are back in their lists.

<details>
<summary>Türkçe</summary>

- **Bir oturum için tek menü.** Bir satırın ⋯ düğmesi, bir satıra ya da sekmeye sağ tık ve sohbetin başlığı aynı menüyü açar; başlığa sağ tık artık metnini seçmez.
- **Menüden Şurada aç.** Bir oturumu yeni bir pencerede ya da ekrandakinin yanında, klasörünü de düzenleyicinizde, bir terminalde ya da Finder'da (Windows'ta Dosya Gezgini'nde) açın.
- **Her işlem için bir tuş.** Menü açıkken Sabitle, Okunmadı olarak işaretle, Yeniden adlandır, Çatalla ya da Arşivle'nin yanındaki harf onu çalıştırır, ⌫ siler.
- **Ertele kaldırıldı.** Ertelediğiniz oturumlar listelerine geri döndü.

</details>

## 0.0.49 (2026-12-08)

- **The window opens whole.** Renviel's window comes up once it is ready, in your theme's colour, at full size, without a white flash or a screen that fills in piece by piece.
- **Updates move smoothly.** The update card, the install cover and What's new fade in and out instead of changing in one frame, and on Windows the restart shows its tick before the installer takes over.
- **Dialogs, menus and popovers open and close gently.** They fade and grow into place in a fraction of a second; if your system is set to reduce motion, they appear at once.

<details>
<summary>Türkçe</summary>

- **Pencere bütün olarak açılır.** Renviel'in penceresi hazır olduğunda, temanızın renginde ve tam boyutta gelir; beyaz bir parlama ya da parça parça dolan bir ekran olmaz.
- **Güncellemeler yumuşak geçer.** Güncelleme kartı, kurulum ekranı ve Neler yeni tek karede değişmek yerine belirerek gelir ve kaybolur; Windows'ta yeniden başlatma, kurulum devralmadan önce onay işaretini gösterir.
- **Diyaloglar, menüler ve açılır paneller yumuşakça açılıp kapanır.** Saniyenin küçük bir kesrinde belirip büyüyerek yerine oturur; sisteminiz hareketi azaltacak şekilde ayarlıysa anında görünürler.

</details>

## 0.0.48 (2026-12-07)

- **A cursor shows what the agent does.** In the in-app browser, the Device panel and on your desktop, a cursor of dots goes to each place the agent clicks, taps or types, with a short caption.
- **The agent's browser works only where you see it.** It clicks, types and reads a page only while its session is on screen with the browser, and the toolbar says when it is using the page, with Stop.
- **Computer use holds Escape only while it acts.** Esc stops the agent during an action and for two seconds after it; the rest of the time the key is yours. On Windows the label no longer takes focus, and questions close when the turn ends.
- **More on phones and simulators.** The agent can press Back, Home and Enter and long-press. A badge names the device it is using, with Stop, and text the device can't type is refused instead of cut. Open the Device panel from ⌘K.

<details>
<summary>Türkçe</summary>

- **Bir imleç ajanın ne yaptığını gösterir.** Uygulama içi tarayıcıda, Cihaz panelinde ve masaüstünde noktalardan bir imleç ajanın tıkladığı, dokunduğu ya da yazdığı yere gider; yanında kısa bir etiket vardır.
- **Ajanın tarayıcısı yalnızca gördüğünüz yerde çalışır.** Ajan bir sayfada yalnızca oturumu tarayıcıyla birlikte ekrandayken tıklar, yazar ve okur; araç çubuğu ajanın sayfayı kullandığını gösterir ve bir Durdur düğmesi sunar.
- **Bilgisayar kullanımı Esc'i yalnızca işlem sırasında tutar.** Esc ajanı bir işlem sırasında ve ardından iki saniye boyunca durdurur; geri kalan zamanda tuş sizindir. Windows'ta etiket odağı almaz, sorular tur bitince kapanır.
- **Telefon ve simülatörlerde daha fazlası.** Ajan Geri, Ana ekran ve Enter tuşlarına basabilir, uzun basabilir. Bir rozet kullandığı cihazı adıyla gösterir ve Durdur sunar; cihazın yazamayacağı metin kesilmek yerine reddedilir. Cihaz panelini ⌘K'dan açın.

</details>

## 0.0.47 (2026-12-07)

- **Background names read on the light theme.** Each tile's name in Settings → Appearance → Backgrounds is drawn in the text colour on the window's own ground.
- **Updated libraries.** A few of Renviel's building blocks move to their fixed releases.

<details>
<summary>Türkçe</summary>

- **Arka plan adları açık temada okunur.** Ayarlar → Görünüm → Arka planlar'daki her kutucuğun adı, pencerenin zemininde yazı rengiyle çizilir.
- **Güncellenen kütüphaneler.** Renviel'in birkaç yapı taşı düzeltilmiş sürümlerine geçti.

</details>

## 0.0.46 (2026-12-07)

- **Backgrounds.** Settings → Appearance → Backgrounds adds a gradient, lines, a grid, grain and your own picture, all drawn in dots and each one tunable.
- **A picture for every change.** Each point in What's new shows over a moving picture of its topic.
- **Tabs start with their title.** An idle tab no longer keeps an empty space before it.
- **What's new reads as a title and a line.** A point's bold start is no longer cut mid-sentence.
- **A chosen tile shows it's chosen.** The ring around a picked background, theme or colour stays after the click.

<details>
<summary>Türkçe</summary>

- **Arka planlar.** Ayarlar → Görünüm → Arka planlar'a geçiş, çizgiler, ızgara, kumlanma ve kendi resminiz eklendi; hepsi noktalarla çizilir ve her biri ayarlanabilir.
- **Her yenilik için bir resim.** Yenilikler'deki her madde kendi konusunun hareketli resmiyle görünür.
- **Sekmeler başlıklarıyla başlar.** Boştaki bir sekme artık başlığından önce boş bir yer bırakmaz.
- **Yenilikler başlık ve açıklama olarak okunur.** Bir maddenin kalın başlangıcı artık cümlenin ortasında kesilmez.
- **Seçtiğiniz kutucuk seçili görünür.** Seçilen arka planın, temanın ya da rengin çerçevesi tıklamadan sonra da kalır.

</details>

## 0.0.45 (2026-12-07)

- **What's new comes up as soon as Renviel opens** after an update.
- **The steps are easier to tell apart**, and a count shows where you are.
- **Pointing at What's new holds it**, and it goes on when you move away. Any key but Escape stops it too.

<details>
<summary>Türkçe</summary>

- **Yenilikler, güncellemeden sonra Renviel açılır açılmaz gelir.**
- **Adımlar birbirinden kolayca ayrılır**, bir sayaç nerede olduğunuzu gösterir.
- **Fare Yenilikler'in üzerindeyken durur**, uzaklaşınca devam eder. Escape dışında bir tuş da durdurur.

</details>

## 0.0.44 (2026-12-07)

- **Renviel's tools on every CLI.** OpenCode, Copilot, Cursor, Grok, Pi and Antigravity can read your other sessions and use the in-app browser too.
- **The agent's browser** takes screenshots, reads network requests and runs read-only scripts you allow. With Verify after changes on, a card offers to check a change in the browser.
- **Three sessions side by side.** A pane moves to its own window with what you typed.
- **Thinking off** for models that can answer without thinking.
- **/btw** answers from a copy of the session where the CLI can branch it, and says when it used a summary instead.
- **Rewind on Codex** cuts Codex's own thread.
- **Review threads:** reply to them and resolve them from the pull-request inbox.
- **GitLab issues** start a session on their own branch.
- **Window snapshots** can also attach the window's text. Computer use on Windows sees a window's controls, and typing into a password field is refused.
- **Settings → Data** moves scratch folders left behind to the Trash. The in-app browser can open its developer tools.
- **CLI updates** wait for the network after sleep instead of failing.

<details>
<summary>Türkçe</summary>

- **Renviel'in araçları her CLI'da.** OpenCode, Copilot, Cursor, Grok, Pi ve Antigravity de diğer oturumlarınızı okuyabilir ve uygulama içi tarayıcıyı kullanabilir.
- **Ajanın tarayıcısı** ekran görüntüsü alır, ağ isteklerini okur ve izin verdiğiniz salt okunur betikleri çalıştırır. Değişiklikten sonra doğrula açıksa bir kart değişikliği tarayıcıda denetlemeyi önerir.
- **Yan yana üç oturum.** Bir bölme, yazdıklarınızla birlikte kendi penceresine taşınır.
- **Düşünme kapalı:** düşünmeden yanıt verebilen modellerde.
- **/btw** CLI'ın dallandırabildiği yerde oturumun bir kopyasından yanıt verir; özet kullandıysa bunu söyler.
- **Codex'te geri sarma** Codex'in kendi konuşmasını keser.
- **İnceleme yorumları:** pull request kutusundan yanıtlayın ve çözüldü olarak işaretleyin.
- **GitLab issue'ları** kendi dalında bir oturum başlatır.
- **Pencere görüntüleri** pencerenin metnini de ekleyebilir. Windows'ta bilgisayar kullanımı pencerenin denetimlerini görür; parola alanına yazma reddedilir.
- **Ayarlar → Veri** geride kalan geçici klasörleri Çöp Kutusu'na taşır. Uygulama içi tarayıcı geliştirici araçlarını açabilir.
- **CLI güncellemeleri** uykudan sonra başarısız olmak yerine ağı bekler.

</details>

## 0.0.43 (2026-12-02)

- **Security review.** A full audit's findings are fixed: the issue queue, agent tools, the in-app browser, file links, undo and git reads are all tighter.
- **Issue queues start with no MCP servers.** A queue runs on a Claude, Codex or Pi account. You read an outside author's issue in the queue before you tick it.
- **Untrusted folders keep CLAUDE.md.** Project skills, commands and agents in a folder you haven't trusted can't run hooks or approve tools by themselves. If git is refused, a card shows what helps.
- **Devices ask per app.** Taps and typing in a browser are asked each turn, with the text shown.
- **What's new opens in the middle** after an update, and the update button fills as it downloads.
- **Your avatar:** a larger face, sixteen shapes, a palette and a colour of your own.
- **Antigravity:** Google's terms now allow using it through Renviel, so the warning is gone.

<details>
<summary>Türkçe</summary>

- **Güvenlik incelemesi.** Kapsamlı bir denetimin bulguları düzeltildi: issue kuyruğu, ajan araçları, uygulama içi tarayıcı, dosya bağlantıları, geri alma ve git okumaları daha sıkı.
- **Issue kuyruğu MCP sunucusuz başlar.** Kuyruk Claude, Codex ya da Pi hesabıyla çalışır. Dışarıdan birinin issue'sunu işaretlemeden önce kuyrukta okursunuz.
- **Güvenmediğiniz klasörlerde CLAUDE.md kalır.** Böyle bir klasördeki proje skill'leri, komutları ve ajanları kendi başına hook çalıştıramaz ya da araç onaylayamaz. Git reddedilirse bir kart neyin işe yarayacağını gösterir.
- **Cihazlar uygulama başına sorar.** Tarayıcıda dokunma ve yazma her tur, yazılacak metinle birlikte sorulur.
- **Yenilikler güncellemeden sonra ortada açılır**, güncelleme düğmesi indirme sürdükçe dolar.
- **Avatarınız:** daha büyük yüz, on altı şekil, bir palet ve kendi renginiz.
- **Antigravity:** Google'ın şartları artık onu Renviel üzerinden kullanmaya izin veriyor; uyarı kaldırıldı.

</details>

## 0.0.42 (2026-12-01)

- **Suggestions in your avatar's voice.** Compacting, the while-you-were-away recap, a project check, a scheduled task and a message from another session now come from your own avatar, with its face and name. Duo still brings second opinions; the other characters are gone.
- **Guards without a face.** Permission, usage limit and folder trust cards show an icon and a title.
- **One switch for suggestions.** Settings → Avatars → Suggestions turns every optional suggestion on or off, and each kind on its own. It shows what Renviel learned from your answers, and Forget clears it.
- **A larger avatar to customise.** Your face sits large on its own stage, with the Show switch on its corner.
- **GPT-5.6 Sol cost.** Turn costs use OpenAI's listed price.

<details>
<summary>Türkçe</summary>

- **Öneriler avatarınızın sesiyle.** Bağlamı sıkıştırma, siz yokken özeti, proje denetimi, zamanlanmış görev ve başka bir oturumdan gelen mesaj artık kendi avatarınızdan, onun yüzü ve adıyla gelir. İkinci görüşü yine Duo getirir; diğer karakterler kaldırıldı.
- **Yüzsüz koruma kartları.** İzin, kullanım limiti ve klasör güveni kartları bir simge ve başlık gösterir.
- **Öneriler için tek anahtar.** Ayarlar → Avatarlar → Öneriler, isteğe bağlı tüm önerileri ve her türü ayrı ayrı açıp kapatır. Renviel'in yanıtlarınızdan öğrendiklerini gösterir; Unut ile silinir.
- **Daha büyük avatar.** Yüzünüz kendi sahnesinde büyük durur; Göster anahtarı köşesindedir.
- **GPT-5.6 Sol maliyeti.** Tur maliyetleri OpenAI'nin listelediği fiyatı kullanır.

</details>

## 0.0.41 (2026-12-01)

- **A new install window on Mac.** The .dmg opens on Renviel's dot field, with the way to Applications drawn in dots and the app and the folder in the middle of the window.
- **Labels you can read.** The names under the icons sit on light pills, so they read in light and dark mode.

<details>
<summary>Türkçe</summary>

- **Mac'te yeni kurulum penceresi.** .dmg, Renviel'in nokta dokusuyla açılır; Applications'a giden yol noktalarla çizilmiştir, uygulama ve klasör pencerenin ortasındadır.
- **Okunan etiketler.** Simgelerin altındaki adlar açık renkli zeminlerin üzerinde; açık ve koyu temada okunur.

</details>

## 0.0.40 (2026-12-01)

- **Updates show up on their own.** Renviel looks for a new version every half hour while it is open, and again when you come back to it.
- **A dot when the card is out of sight.** With the session list closed or a page open, a dot on Settings in the rail says an update is ready; a click opens About.
- **Updates in Settings.** In Settings → About a waiting update is its own row, with the same Update button that fills as it installs.

<details>
<summary>Türkçe</summary>

- **Güncellemeler kendiliğinden görünür.** Renviel açıkken yarım saatte bir ve ona geri döndüğünüzde yeni sürüme bakar.
- **Kart görünmediğinde bir nokta.** Oturum listesi kapalıyken ya da bir sayfa açıkken raydaki Ayarlar'ın üzerindeki nokta güncellemenin hazır olduğunu söyler; tıklayınca Hakkında açılır.
- **Ayarlar'da güncelleme.** Ayarlar → Hakkında'da bekleyen güncelleme kendi satırında, kurulurken dolan aynı Güncelle düğmesiyle görünür.

</details>

## 0.0.39 (2026-12-01)

- **Projects and Sessions.** Grouped by project, the session list has two sections: Projects, a group per folder, and Sessions, the ones you started without a folder.
- **A folder for each project.** A project without an icon shows a folder in your theme's colour.
- **Opens maximized.** Renviel's window fills the screen when it opens.
- **Menus in the new colours.** Menus, popovers and notifications in the dark theme now match the chat.
- **One height per row.** Controls side by side line up, from the composer to the Customize toolbar and the session tabs.
- **Plainer Customize.** The icons are calm and in Renviel's colours, and Discover goes straight to the search and the cards.
- **A smaller count on the rail.**

<details>
<summary>Türkçe</summary>

- **Projeler ve Oturumlar.** Projeye göre gruplandığında oturum listesinde iki bölüm var: her klasör için bir grupla Projeler, klasör seçmeden başlattıklarınızla Oturumlar.
- **Her projeye bir klasör.** Simgesi olmayan bir proje, temanızın renginde bir klasörle görünür.
- **Ekranı doldurarak açılır.** Renviel'in penceresi açılırken ekranı doldurur.
- **Menüler yeni renklerde.** Koyu temada menüler, açılır pencereler ve bildirimler artık sohbetle aynı tonda.
- **Her satırda tek yükseklik.** Yan yana duran kontroller, mesaj kutusundan Özelleştir'in araç çubuğuna ve oturum sekmelerine kadar aynı hizada.
- **Daha sade Özelleştir.** Simgeler sakin ve Renviel'in renklerinde; Keşfet doğrudan arama ve kartlarla açılır.
- **Rayda daha küçük sayı.**

</details>

## 0.0.38 (2026-12-01)

- **Updates in one card.** A new version waits at the bottom of the session list with its number in a picture. Update installs it right there: the button fills as it downloads, then Renviel opens again by itself.
- **Running turns are asked about first.** Update anyway stops them; Install when they finish waits and starts by itself.
- **Remind me later.** It hides the card for a day.
- **Installs as Renviel opens.** An update you left waiting installs at the next launch, over the whole window.
- **Progress where you look.** The download shows on the notch island on a Mac and on Renviel's taskbar button on Windows.
- **What's new, in the app.** After an update, a line at the bottom of the list shows what changed, one thing at a time.
- **Release notes in your language.** Notes written in Turkish show in Turkish, in the app and on the site.
- **Corners that line up.** Boxes inside boxes now follow the outer corner.

<details>
<summary>Türkçe</summary>

- **Güncellemeler tek kartta.** Yeni sürüm, numarası bir görselin içinde, oturum listesinin altında bekler. Güncelle'ye basınca orada kurulur: buton indirdikçe dolar, sonra Renviel kendiliğinden yeniden açılır.
- **Çalışan turlar için önce sorar.** Yine de güncelle onları durdurur; Turlar bitince kur bekler ve kendiliğinden başlar.
- **Daha sonra hatırlat.** Kartı bir gün gizler.
- **Açılırken kurulur.** Beklettiğiniz güncelleme bir sonraki açılışta tüm pencerede kurulur.
- **İlerleme baktığınız yerde.** İndirme Mac'te çentik adasında, Windows'ta Renviel'in görev çubuğu düğmesinde görünür.
- **Neler yeni, uygulamada.** Güncellemeden sonra listenin altındaki bir satır neyin değiştiğini tek tek gösterir.
- **Sürüm notları sizin dilinizde.** Türkçe yazılan notlar uygulamada ve sitede Türkçe görünür.
- **Köşeler birbirine uyuyor.** İç içe kutular artık dıştaki köşeyi izliyor.

</details>

## 0.0.37 (2026-11-30)

- Your avatar shows on the notch island and in the usage window of the menu bar or tray too, doing the same thing as on the rail.
- Changes to your avatar in Settings show at once but are kept only when you save; Cancel puts it back as it was.
- Customize's hover panel has room for its descriptions.

## 0.0.36 (2026-11-30)

- Avatars have their own tab in Settings: your avatar's name, shape, colour, motion and what it learned, and what the suggestion characters learned. Customize your avatar from its menu on the rail opens it.
- Menus and the rail's hover panels are as wide as what they hold, so short menus no longer leave empty space.

## 0.0.35 (2026-11-30)

- Your own avatar sits at the bottom of the rail. Its motion shows how your sessions are doing: it waits with you when one needs an answer, thinks and then works while a turn runs, and settles when a reply is ready. Point at it to see what each session is doing; click it to open the one that needs you most. It learns when you start turns and how quickly you answer, and nudges you when something waits much longer. Set its name, shape, colour and motion in Settings → Appearance → Your avatar.
- Sessions you open stay as tabs at the top of the window. Drag to reorder, close with ×, and use ⌃Tab for the next one. The session's tools moved up beside them.
- The session list is calmer: one line per session, plus a second line only while one waits, fails or works. The detailed view shows the providers, the branch and the last message. Rest the pointer on a row to peek at it.
- Dot pictures behind the app: mountains, a sunset, the night sky, waves and more, set in Settings → Appearance → Background.
- The suggestion characters learn from your answers. A suggestion you turn down a few times waits a while, and Mira learns when you like to compact. Settings → Appearance shows what they learned and lets you forget it.
- No more blue progress: bars, rings and spinners use the text colour. Focus rings show only while you move through the app with Tab.
- The message rail's ticks are closer together and hide in a narrow chat.

## 0.0.34 (2026-11-30)

- Charts in the chat move: when an agent sends new data, bars, lines, slices, ticks and rows move to their new places instead of being redrawn, and what left fades out.
- Bar and line charts can carry a headline whose value rolls to the bar or point you point at, plus an average line and target lines. Bars stay slim on a wide chat; the crosshair and its card glide from point to point.
- A donut's slice steps out when you point at it and its value rolls into the middle. Numbers can roll digit by digit.
- Charts can be walked with the arrow keys.
- Charts measure their own spacing: no clipped names, no overlapping labels, even card padding. New kinds: combined bar and line, box plots, dumbbells, bullets, sortable tables, trees and flowcharts.
- New session has a plus icon.

## 0.0.33 (2026-11-27)

- Model picker: a model shows the one context window it runs with; no hint line under the effort slider and no usage line under the accounts; a little room under the last model.
- Add account is simpler: no footnote, and the provider box is as tall as Log in. Other fields and their buttons line up the same way.

## 0.0.32 (2026-11-27)

- The model picker opens on the effort: the model and its level on one line, a slider under them. Click the model to see your accounts as tabs and their models; Add account… is at the bottom, and a model of another account asks before the session moves.
- Each permission level in the Mode menu has a short line on what it allows.
- Every effort level has its own colour, not only the top one.
- Lines inside dialogs are softer.
- The helper agents watch the cursor: their eyes follow it nearby, a sleeping one wakes up, and left alone they doze off.

## 0.0.31 (2026-11-27)

- Icons are drawn with a lighter stroke, in every window and on the website.
- The right and bottom panel buttons use the same plain panel icon as the sidebar button, without an arrow, open or closed.

## 0.0.30 (2026-11-27)

- Every text field is in the app's font now; a few (the CLI path, custom endpoint fields, memory, cron, branch name) were still in a code font.
- Scheduled tasks with no task yet: no Results tab and no New button at the top; the middle of the page invites your first task.

## 0.0.29 (2026-11-27)

- Scheduled tasks is now a page of cards: a running task shows its current step and a bar of the time so far against how long it usually takes; each task card shows its last runs, when it runs next and a switch. Right-click a card to run it now, edit or delete it.
- Ready-made tasks (morning summary, pull request digest, dependency check and more) open the editor filled in, for you to check and save.
- With no tasks yet, the page invites you to add your first one.
- The open island no longer lists limits; a Usage button opens them in the app.

## 0.0.28 (2026-11-27)

### Changed
- The rail's icons stay the same whether the session list is open or closed. New session and Search live at the top of the list; with the list closed, ⌘K and Sessions reach them.
- The button that shows or hides the session list keeps one icon in both states.

## 0.0.27 (2026-11-27)

- Home at the top of the rail leaves Settings, Customize or Scheduled tasks and takes you back to your session or the start view.

### Fixed
- In Settings, the Sessions icon and ⌘B now leave Settings and show the session list, instead of toggling a list you couldn't see.
- Opening Customize while Settings is open shows Customize.
- Renaming an account from its menu works again, in a small dialog with the name selected.
- The emoji picker's search field takes the focus when it opens.

## 0.0.26 (2026-11-27)

- New session starts in the message box: your last folder and its account come ready, so type and press Enter. Change the folder, the account and model, and how actions are approved right there; ⌘Enter starts in the background.
- Settings opens as a full page instead of a window. Unsaved changes wait while you look at a session, and the back arrow brings you back to them.
- Settings → Storage shows how much space Renviel and each account's CLI use on your computer, per provider, with your largest sessions.

### Changed
- The menu-bar icon on macOS is a plain mark that follows the menu bar's look, and the Windows icon is larger at small sizes.
- The light around cards turns in grey instead of colours.
- Text fields use the app's own font.
- Own prices and model names were removed from Settings → Usage.

## 0.0.25 (2026-11-26)

- Back and forward arrows at the top left go through the sessions and pages you looked at: ⌘[ and ⌘] on macOS, Alt+← and Alt+→ on Windows, or the mouse's side buttons.
- On Windows, the top left also has the button that shows or hides the session list.
- Each session in the list shows the start of its last reply under its title.

### Changed
- In menus, the chosen item has a tick on its right.
- Menus and pop-ups open from the left edge of what you clicked.

### Fixed
- Missing space above some Settings sections, such as Prices in Usage.

## 0.0.24 (2026-11-26)

- Renviel has its own font: Inter on Windows; macOS keeps its system font.
- The session list starts with New session and Search, and the grouping is one icon beside "Sessions".
- The right panel opens on the session's changes. With no changes, it lists the panels you can open there.
- The session's blocks are cards of their own. Context and Environment always show; the others only when they have something.

### Changed
- New colours: a softer white in the light theme; in the dark theme a deeper chat with darker panels around it.
- The app icon fills its space on Windows, as large as other apps in the taskbar and Start menu.

## 0.0.23 (2026-11-26)

- Editing, retrying or rewinding a request in a Claude session now keeps Claude's own conversation: Claude drops the cut messages itself, so it keeps its context instead of starting over from a summary.

## 0.0.22 (2026-11-26)

- **Pi** is a new provider: sign in to the services you use with `/login` in Pi's own terminal, pick any of their models, and give second opinions in read-only mode.
- A new window layout: an icon rail on the left, the session list beside it with two-line rows you can group by project, status or date, and the chat in a rounded card of its own.
- The helper agents have new faces: a simple shape with two eyes that thinks, works, waits and finishes with small animations.
- Visuals in the chat can be updated in place, keep their own state, send text to the message box, and be saved or copied as a picture. The session's Visuals block lists them, and one opens in a window of its own.
- A Claude account can review your changes with Claude's own reviewer.
- Renviel warns before a Claude sign-in runs out, and offers to compact a big Claude session that sat idle for over an hour.
- Removing a plugin that another installed plugin needs asks first.

### Changed
- Qwen Code, Kiro and Amp are no longer offered. Their accounts' data stays until you remove it in Settings → Data.
- The session board was removed; group the session list by status instead.
- On macOS every shortcut is ⌘ only, so Ctrl+E, Ctrl+K and the like edit text again.
- One type scale, one set of control heights and status colours across the app; the message box is lighter, and the goal loop is in its + menu.
- Large data folders load and stream much faster, and the app uses less power while idle.

### Fixed
- A session started from Customize or a comparison now comes to the front.
- The goal loop starts with the request you send, never with an unrelated turn.
- The usage-limit card and an error's Retry stay after a second opinion.
- A message that couldn't be sent goes to the stash when the box already has new text.
- Typing with a Japanese or Chinese input method no longer sends a half-written answer.
- Many smaller fixes from a full review of the app, and security hardening throughout.

## 0.0.21 (2026-11-14)

### Fixed
- Visuals an OpenAI (Codex) account draws now show in the chat.
- An opened picture fits the window instead of being cut off.
- In full screen on macOS, the buttons at the top left move to the edge once the window buttons are hidden.
- The Tasks panel opens with Scheduled tasks and Workflows folded; open them with their title and they stay open.

## 0.0.20 (2026-11-14)

### New
- **A circle under the send button.** It shows how full the session's context is and, inside it, the account's tightest limit. Click it for the numbers, each limit with its reset time, and Compact now.
- **Appearance previews as you click.** A palette, an accent colour, a code theme or a chat width shows at once. Save keeps it; Cancel or Esc puts the saved look back.

### Changed
- Panels, the terminal, the side-by-side view and the sidebar open and close at once.
- The model list shows how far a model's context can go, for example "500k · up to 872k".

## 0.0.19 (2026-11-14)

### New
- **Rewind to any request.** Go back to before a request with "Code and conversation", "Code only" or "Conversation only" (a request's menu, History, or /rewind). Files you edited yourself between turns stay.
- **Plans and forks.** A plan can start a new session ("Implement in a new session") or be saved as Markdown. A fork can carry its work back to the session it came from, as a note in that session's message box.
- **Stage what you commit.** Stage, unstage or discard whole files or single changes, and commit only what is staged. The Changes panel can show the last turn, what is staged, one commit or the branch against its base.
- **Agents can read more.** With your OK in Settings, an agent can read the session's terminal. It can also read the console of the browser page it opened, older parts of other sessions, and the dev servers it started.
- **Back where you left off.** A line says what happened while you were away. A key takes you to the next session that needs you, a session can be marked unread or snoozed until later, and renviel:// links open a session or fill in a new one (they never send anything).
- **In the message box.** Stash a draft, send and start a new session, start one in the background, choose whether a message sent during a turn waits or joins it, star models, and choose how much of a turn's work the chat shows. Claude can fall back to another model of the same account when one is busy, and Codex has Fast mode.
- **Pull requests and upkeep.** Watch a pull request and get a draft when checks fail or reviews arrive. Review changes with Codex's own reviewer. Unused, clean branch folders can be removed by themselves.
- **Your shortcuts.** Move the app's shortcuts in Settings, and choose separately whether approvals and questions notify you.

### Fixed
- Several small fixes found while putting these together.

## 0.0.18 (2026-11-14)

### New
- **One picker for the account and the model.** The chip under the message box shows the account's mark, the model and the effort. It opens one panel: your accounts on the left, the chosen account's models and the effort on the right. Picking another account's model switches to that account, with the handoff note as before.
- **Side by side is easy to reach.** A button in the chat header opens a list of recent sessions to show beside this one. You can also use ⌘K, drag a session from the sidebar onto the right half of the chat, or press ⌘D (Ctrl+D on Windows).

### Changed
- **No more "Auto" model.** A model is always named, like in the Claude and Codex apps: the one you picked, your default from Settings, the model your account or project settings name, or the CLI's own default. The effort is shown by name too.
- **A darker dark theme.** The chat, the sidebar, panels and cards are darker, and lines and fields stay visible on them.

### Fixed
- The handoff divider names the model the next turn really runs.
- Error text and some faint text are easier to read.

## 0.0.17 (2026-11-13)

### Fixed
- The marks on the conversation's side rail are easier to hit: each one takes clicks over a full 24 by 24 points. The rail shows as many as fit beside the conversation.

## 0.0.16 (2026-11-13)

### New
- **Scheduled tasks is a page of its own**, like the Board, with Back and the sidebar row selected while it is open.
- **⌘K opens what you typed.** Type part of a session's name and press Enter to open it; a search that matches nothing opens the search in the conversation. With nothing typed it shows your recent sessions, with their folder and when they were last used.
- **The New session dialog suggests your recent folders** and says what is missing before you can start.

### Changed
- Provider accounts are called accounts everywhere. In Settings the pages are now "Renviel account" and "Provider accounts".
- An account has the same name everywhere, and two accounts on one sign-in are told apart.
- Account groups in the sidebar start closed, so your sessions show first. Each group remembers whether you opened it.
- Settings opens where you left it, shows Close on pages with nothing to save, and grows on large screens.
- Theme choices read Light, Dark and System everywhere.
- In the editor, the Files panel steps aside for the editor's own file tree.

### Fixed
- Session titles in the sidebar and the chat header use the room they have.
- Faint text in the light theme is easier to read.
- One approval notice per session, and notices shown over a dialog can be clicked without closing it.
- Small buttons are easier to hit.
- Cards of one turn line up.

## 0.0.15 (2026-11-13)

### New
- **Antigravity is back.** Add a Google Antigravity account and use it like any other. Google's terms don't allow its use in other apps, so the risk is yours; Add account says so.
- **Dev servers show everything they run.** Each one lists its command, the environment its launch.json sets and, for a package.json script, the script itself. If the file changes after you look, Renviel asks you to look again before starting it.

### Changed
- Gemini CLI, Kimi Code, MiMo Code, Factory Droid, Goose and Cline are no longer offered. Your old sessions stay; switch them to another account to go on. Settings → Data can remove what those accounts left on disk.
- An approval card never shows a command or tool input cut short: if it is too long to show in full, it is declined instead.

### Fixed
- "Allow once" on an Antigravity card never gives a standing permission.
- "Sign in again" on an Antigravity account keeps the old sign-in until the new one works.
- An Antigravity conversation that can't be resumed starts again with what came before, not from nothing.
- A model refusing a request is no longer mistaken for a usage limit.
- Command cards show the folder a command really runs in.
- A note proposed during a review or a second opinion always waits for you, even with auto-accept on.
- CLI update checks keep their schedule when the Mac sleeps.

## 0.0.14 (2026-11-09)

### New
- **Your coding CLIs stay current by themselves.** CLIs Renviel installed, and those with an update command of their own, now update automatically while no agent uses them (on by default; Settings → Models → CLI updates).
- **CLIs you installed yourself are never changed without you.** When a new version of a CLI you installed with npm or Homebrew is out, Renviel tells you once, with an Update button, or the exact command to run when it can't run it for you.
- **A warning for old CLIs.** A CLI older than the version Renviel was checked with is flagged, so you hear about it before something breaks.

### Fixed
- An update waiting behind another install no longer blocks that CLI meanwhile.
- If you turned off Claude Code's own auto-update, Renviel respects it and only lets you know about new versions.

## 0.0.13 (2026-11-09)

### New
- **CLI updates.** Settings → Models → CLI updates lists each installed coding CLI and keeps it current: the CLIs Renviel installed show their version and an Update button, CLIs with an update command of their own get Check and update, and CLIs you installed yourself are left alone. Turn on "Update CLIs automatically" to have it done for you while no agent uses the CLI (off by default).

### Fixed
- A message the app can't send stays in the message box, and Edit or Retry no longer lose the request when the send is refused.
- Deleting a session from the sidebar asks first.
- Update now → Try again works after a failed download, and an update no longer installs over a running agent.
- Installing a plugin on one account no longer holds up the other accounts.
- An approval or question card left open for more than five minutes no longer disappears as if it was answered.
- "Work on this pull request" works in a fork checkout.
- A visual in the chat can't open web pages by itself.
- A memory note that wouldn't reach the agents is refused instead of being kept silently, and notes are saved safely.
- On Windows, Ctrl+Alt+B opens the side panel without also closing the sidebar.
- Better contrast on the light theme, and many Turkish wording fixes.

## 0.0.12 (2026-11-04)

- **A clear word on ChatGPT Free and Go.** These plans list Codex only in OpenAI's desktop app, so the Codex CLI may not run on them. When you sign in to Codex with one of them, Renviel now tells you once, and a line above the message box says it in that account's sessions. Nothing is blocked: if your plan does run the CLI, keep going.

## 0.0.11 (2026-10-27)

- **Updates you can't miss.** A waiting update sits at the bottom of the sidebar until you install it, instead of a notice that disappears.
- **Installs at the next launch.** Close Renviel with an update waiting and it installs by itself the next time you open it.
- **A clearer install.** One window shows what's new, then each stage (download, install, restart) with a progress bar, and says plainly if something goes wrong.

## 0.0.10 (2026-10-27)

- **Plain text in the chat.** A step's request and output, error lines, check results and approval cards are written in the app's own font. Only code blocks, files and diffs keep the code font.
- **Docs.** [docs.renviel.com](https://docs.renviel.com) explains each part of the app, from accounts and sessions to branches and scheduled tasks, and keeps these release notes.

## 0.0.9 (2026-10-27)

- **A calmer working line.** While the agent works, a plain line shows Renviel's own animated mark, the current step and the time and tokens, instead of a boxed pill with a tiny provider logo.
- **Notifications that fit.** A notification is as wide as what it says, with its text and button on one line.
- **Tidier Settings.** The branch folder options sit in one card instead of two touching ones.

## 0.0.8 (2026-10-27)

- **What's new, inside the app.** The profile menu's What's new opens the release notes in a window of their own instead of the browser.
- **Docks that slide.** The right and bottom panels open and close with a short slide, like the sidebar.
- **A plainer model picker.** Every effort level is named under the slider, the top level warns that it uses much more of your plan's limits, and the extra icons are gone.
- **Usage as meters.** Claude Code's `/usage` answer shows each limit as a bar with its reset time instead of a paragraph.
- **Tidier chrome.** The composer shows the account as its provider's mark (the name on hover), the profile row has one chevron and no extra gear, the bug handle on the window's edge is gone (Report a bug is in the profile menu), and agent faces glow round.

## 0.0.7 (2026-10-27)

- **Visuals when you ask for them.** Ask Claude Code or Codex for a chart, a diagram or something interactive and the agent now draws it right in the chat instead of describing it. If a reply comes back as text only, a "Show as a visual" button sits under it.
- **Steps in plain words.** The agent's steps read as sentences ("Searched the code for …", "Read main.rs", "Started a subagent") instead of tool names, file paths and raw input, in the chat and everywhere a running turn is shown. The exact command is still one click away.
- **Quieter working line.** It no longer says "Esc to stop" (Esc still stops).
- **Notifications in the app's look.** Toasts are a calm card with the colour only on the icon, not a red alert box.
- **Settings controls fit their text.** Buttons and selects in Settings are as wide as what they show.

## 0.0.6 (2026-10-27)

**Visuals in the chat**
- Claude Code and Codex agents can now show live, interactive visuals right in the conversation: charts, diagrams, explorable explanations with sliders, small calculators.
- They take Renviel's look and follow the light or dark theme as you switch.
- Each visual has full screen, reload, open in browser and save as HTML.
- Visuals run isolated: no network, no access to the app or your files.

## 0.0.5 (2026-10-27)

**A quieter chat**
- The line under an answer (model, time, tokens, files, undo) shows when you hover the message.
- While the agent works, the current step shows once, in the status pill.
- The message box's focus is a soft border in the theme's own colour; the usage button left the message box.
- An element picked in the browser is added as a small attachment instead of a page of text.

**Fixes**
- The menu-bar usage popover no longer looks greyed out when Renviel's theme differs from the system's.
- The notch island stays within the notch, so it no longer touches full-screen apps.

## 0.0.4 (2026-10-26)

**New colours**
- Dark: the chat is #141414 and the sidebar #212121. Light: a white chat beside a toned sidebar.

**Watching the agent work**
- The working line is a small status pill: the account's mark in a spinning ring, the current step and the time.
- Tool steps shimmer while they run and tick when done; the steps line shows which tools were used and how long they took. An opened step has a copy button for its input.
- The plan card counts finished steps and marks each with a ring, a spinner or a check.
- Sources show a small mark for each site.
- A picture being made shows a canvas with its prompt and size until it is ready.

**Compare**
- Each side has a letter, the first to finish is marked, and time, tokens and cost sit in a footer.

## 0.0.3 (2026-10-26)

**See what the agent made**
- Pictures a turn creates (SVG, PNG, JPG…) show as previews under the answer; click to open them.
- HTML pages the agent writes get an "Open in browser" card, and links to the agent's files in its answer now work.

**A calmer chat**
- Commands read in plain words ("Read package.json", "Ran the tests") instead of long shell lines; the exact command is one click away.
- The turn line under an answer is shorter: the token count with an icon (the split, cache share and price on hover) and Undo as an icon.
- The mode menu is titled "Mode".

**Installing CLIs**
- Installs show their stage, a percentage, the download size, the time left and the time so far, and say when they wait for another install.

**Also**
- New session: "No project" and "From a terminal" as two short buttons.
- Pictures for agents now go through a Codex account signed in with ChatGPT only; image MCP servers such as Higgsfield are in the MCP directory.

## 0.0.2 (2026-10-26)

**Agents can do more**
- Renviel tools for Claude Code and Codex turns: read your other sessions, leave a message for another session, propose memory notes and scheduled tasks. Nothing is sent, kept or scheduled without you.
- The agent's browser: an agent can open, read and use pages in the in-app browser. Other sites need your OK first.
- Pictures: with a Codex account signed in with ChatGPT, agents can make images. You're asked once per session. An image MCP server such as Higgsfield works too.
- Computer use (experimental, off by default): agents can work other apps, with your OK for each app.
- Simulators and devices: iOS simulators and Android devices in a panel, for you and, if you allow it, for agents.

**Working with sessions**
- Board view, side by side sessions, archive, and sessions with no project folder.
- Side questions (`/btw`) answered by the same account without touching the main thread.
- Subagent transcripts: open what a subagent was asked, did and answered.
- Window snapshots into a message, from the composer or a global shortcut.
- File viewers for PDF, images, audio, video, tables, Mermaid and notebooks.
- Dev servers from launch.json or package.json, started and stopped by you.

**Git and reviews**
- Pull-request inbox: review requests, your pull requests and this repository's, with the diff and checks.
- GitLab: merge requests, pipelines, review notes and issues through `glab`.

**Also**
- Cron schedules for scheduled tasks; memory notes every agent gets.
- Browser profiles: default, this session only, or named.
- Keep the computer awake while a turn runs.
- Dictation on Windows through the system's own speech recognition.
- Chat: a thinking line, citation chips and deploy cards; the session's blocks beside the chat.
- Renviel is now open source under Apache-2.0. Signing in is optional and unlocks nothing; guest mode is gone.

## 0.0.1 (2026-10-25)

Renviel is in beta. From this release on, every release gets its own version number, starting at 0.0.1.

### New

- Windows: the island now shows running sessions and the ones waiting for you in a small pill at the top of the screen.
- The bottom of the sidebar shows your account, with a menu for Settings, Usage, language, help and signing out. Settings also opens with ⌘, (Ctrl+, on Windows).
- Approval cards say where they stand among all the approvals of a turn, also when they come one at a time.

### Fixes

- Dialogs and popups no longer draw blurry text.
- Clicking a session in the island opens it, even when Customize or a comparison is on screen.
- A row's ⋯ no longer stays visible after you click a folder.
- The counts in the sidebar's top rows line up.
- English terms in uppercase labels keep their letters in the Turkish interface.

### Look

- A line separates the sidebar from the chat.
- Warnings are plain coloured text instead of tinted boxes.
- Cards have the same 16px padding on every side.
