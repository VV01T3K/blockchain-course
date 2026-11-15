# Kryptowaluty i technologie blockchain: wymagania projektowe

**System zarządzania cyfrowymi aktywami**

Prowadzący: Stanisław Barański <stanislaw.baranski@pg.edu.pl>

> Transkrypcja dokumentu [Wymagania projektowe Blockchain.pdf](./Wymagania%20projektowe%20Blockchain.pdf).
> W razie rozbieżności wiążący jest oryginalny PDF.

## Wprowadzenie

Celem projektu jest zaprojektowanie i implementacja systemu umożliwiającego tworzenie, posiadanie, przekazywanie oraz wykorzystanie cyfrowych aktywów.

Cyfrowe aktywo reprezentuje unikalny obiekt posiadający właściciela. Przykładem aktywa może być:

- bilet,
- certyfikat,
- voucher,
- licencja,
- prawo dostępu,
- punkt lojalnościowy reprezentowany jako unikalny obiekt,
- prawo do wykorzystania określonego zasobu,
- cyfrowy przedmiot,
- inny obiekt zaproponowany przez zespół.

Zespół może samodzielnie wybrać zastosowanie systemu. Wybrana domena nie wpływa na ocenę.

Każde aktywo musi posiadać co najmniej:

| Pole | Opis |
| --- | --- |
| `uuid` | Unikalny identyfikator aktywa |
| `owner` | Właściciel aktywa |
| `status: ACTIVE \| REDEEMED` | Status aktywa, minimum `ACTIVE` lub `REDEEMED` |

System musi umożliwiać wykonanie trzech podstawowych operacji:

| Operacja | Opis |
| --- | --- |
| `issue()` | Utworzenie aktywa |
| `transfer()` | Przekazanie aktywa innemu użytkownikowi |
| `redeem()` | Wykorzystanie aktywa (`status` -> `REDEEMED`) |

Po wykonaniu operacji `REDEEM` aktywo nie może zostać ponownie przekazane ani wykorzystane.

### Technologia

Technologia wykonania projektu jest dowolna.

W szczególności **nie ma obowiązku wykorzystania blockchaina**.

Zespół samodzielnie podejmuje decyzję o architekturze systemu na podstawie wymagań opisanych poniżej.

Blockchain, smart contract, konkretny język programowania ani konkretny framework **nie są punktowane same w sobie**.

Oceniane jest wyłącznie to, czy system spełnia wymagania oraz przechodzi określone testy.

W przypadku wykorzystania publicznego blockchaina należy korzystać z sieci testowej.

#### Przygotowanie środowiska dla publicznego blockchaina

Zespół wybierający publiczny blockchain musi przygotować środowisko testowe do pracy nad projektem. **Do wysyłania transakcji potrzebne są testowe środki na opłaty transakcyjne (gas).** Można je bezpłatnie uzyskać z kranów (ang. faucet). Tokeny testnetowe nie mają wartości ekonomicznej i służą wyłącznie do testów.

Należy również przygotować co najmniej dwa niezależne endpointy RPC do wybranej sieci, najlepiej od dwóch różnych dostawców. Jest to potrzebne m.in. do niezależnego odczytu i porównania stanu w testach dla wyższych ocen. W zależności od dostawcy wymagane jest założenie bezpłatnego konta i wygenerowanie klucza API.

**Przykładowe środowiska publicznych blockchainów:**

| Sieć testowa | Chain ID | Kran (faucet) | RPC / explorer |
| --- | --- | --- | --- |
| Ethereum Sepolia | 11155111 | [lista faucetów Ethereum.org](https://ethereum.org/developers/docs/networks/)<br>[Alchemy Sepolia Faucet](https://sepoliafaucet.com/)<br>[Google Cloud Web3 Faucet](https://cloud.google.com/application/web3/faucet/ethereum/sepolia) | [Alchemy](https://dashboard.alchemy.com/)<br>[Infura](https://app.infura.io/)<br>[QuickNode](https://dashboard.quicknode.com/)<br>[Etherscan Sepolia](https://sepolia.etherscan.io/) |
| Base Sepolia | 84532 | [Superchain Faucet](https://console.optimism.io/faucet)<br>[Alchemy Base Sepolia Faucet](https://www.alchemy.com/faucets/base-sepolia) | [public RPC: sepolia.base.org](https://sepolia.base.org/)<br>[Alchemy](https://dashboard.alchemy.com/)<br>[QuickNode](https://dashboard.quicknode.com/)<br>[Blockscout](https://base-sepolia.blockscout.com/) |
| Arbitrum Sepolia | 421614 | [Alchemy Arbitrum Sepolia Faucet](https://www.alchemy.com/faucets/arbitrum-sepolia) | [public RPC](https://sepolia-rollup.arbitrum.io/rpc)<br>[Alchemy](https://dashboard.alchemy.com/)<br>[QuickNode](https://dashboard.quicknode.com/)<br>[Arbiscan Sepolia](https://sepolia.arbiscan.io/) |
| OP Sepolia | 11155420 | [Superchain Faucet](https://console.optimism.io/faucet) | [public RPC](https://sepolia.optimism.io/)<br>[Alchemy](https://dashboard.alchemy.com/)<br>[QuickNode](https://dashboard.quicknode.com/)<br>[Blockscout](https://optimism-sepolia.blockscout.com/) |

### Dwie równorzędne ścieżki realizacji

| Ścieżka A – własny system rozproszony | Ścieżka B – publiczny blockchain |
| --- | --- |
| Zespół uruchamia co najmniej trzy niezależne węzły i samodzielnie realizuje mechanizmy replikacji, synchronizacji oraz uzgadniania jednego stanu. | Zespół wykorzystuje istniejącą sieć blockchain jako warstwę replikacji i konsensusu. Autorytatywny stan aktywów znajduje się w blockchainie; lokalna baza aplikacji może pełnić wyłącznie rolę cache, indeksu lub widoku pomocniczego. |

Na potrzeby projektu węzeł oznacza niezależnie uruchomioną instancję systemu posiadającą własny trwały stan i własny interfejs komunikacyjny. Dwa procesy korzystające z tej samej centralnej bazy danych nie są dwoma niezależnymi węzłami. W praktyce trzy węzły mogą być po prostu trzema procesami albo trzema kontenerami uruchomionymi np. przez Docker Compose na jednym komputerze. Nie są wymagane trzy fizyczne maszyny ani osobna infrastruktura.

Obie ścieżki są oceniane równorzędnie. Użycie blockchaina nie daje punktów samo w sobie. Zespół korzystający z publicznego blockchaina deleguje część odpowiedzialności na zewnętrzną sieć i musi potrafić wskazać, które wymagania realizuje własny kod, a które zapewnia wykorzystywana infrastruktura.

## Wymagania względem aplikacji

1. Kod źródłowy projektu znajduje się w repozytorium Git.
2. Repozytorium zawiera instrukcję uruchomienia projektu.
3. Cały system musi być możliwy do uruchomienia przez zespół podczas prezentacji.
4. System musi umożliwiać utworzenie co najmniej trzech niezależnych użytkowników: `Alice`, `Bob`, `Charlie`.
5. Podczas prezentacji system rozpoczyna test z czystego stanu.
6. Zespół musi posiadać możliwość pokazania aktualnego stanu aktywa bez konieczności bezpośredniej modyfikacji kodu programu.
7. Zespół musi umożliwić prowadzącemu obserwowanie wyniku każdej testowanej operacji: `SUCCESS` lub `REJECTED / FAILED`.

Forma interfejsu jest dowolna. Może to być:

- aplikacja webowa,
- aplikacja mobilna,
- aplikacja desktopowa,
- CLI,
- API wraz z prostym klientem.

Estetyka interfejsu nie wpływa na ocenę.

### Wymagania R1–R14

Każde wymaganie jest oceniane binarnie: **PASS** lub **FAIL**.

**PASS** oznacza spełnienie wszystkich warunków wymagania i jego testu. Niespełnienie dowolnego warunku, brak demonstracji albo wynik niejednoznaczny oznacza **FAIL**. Nie ma punktów częściowych.

Aby uzyskać daną ocenę, **wszystkie wymagania dla tej oceny oraz wszystkich ocen niższych muszą uzyskać PASS**.

#### Poziom 3,0

**R1.** System umożliwia utworzenie nowego aktywa o unikalnym identyfikatorze i przypisanie go do wskazanego użytkownika ze statusem ACTIVE.

**R2.** System umożliwia jednoznaczne odczytanie aktualnego właściciela dowolnego istniejącego aktywa.

**R3.** Aktualny właściciel może przekazać aktywo innemu użytkownikowi. Po transferze odbiorca jest jedynym aktualnym właścicielem aktywa.

**R4.** System odrzuca transfer zlecony przez użytkownika, który nie jest aktualnym właścicielem aktywa. Odrzucona operacja nie zmienia właściciela.

**R5.** Aktualny właściciel może wykorzystać aktywo operacją REDEEM. Operacja zmienia status na REDEEMED i zachowuje informację o właścicielu.

**R6.** System odrzuca ponowne REDEEM oraz TRANSFER aktywa o statusie REDEEMED. Właściciel i status pozostają niezmienione.

#### Poziom 3,5

**R7.** Prawo do wykonania transferu wynika z posiadania klucza prywatnego aktualnego właściciela. System akceptuje operację poprawnie autoryzowaną przez właściciela i odrzuca operację bez jego autoryzacji. Klucz prywatny użytkownika nie znajduje się w centralnej bazie aplikacji ani nie jest znany administratorowi.

**R8.** Ta sama operacja wraz z tą samą autoryzacją może zostać skutecznie wykonana tylko raz. System odrzuca jej ponowne przesłanie.

#### Poziom 4,0

**R9.** System przechowuje pełną chronologiczną historię operacji ISSUE, TRANSFER i REDEEM dla każdego aktywa. Każdy wpis zawiera typ operacji, identyfikator aktywa, nadawcę lub poprzedniego właściciela (jeżeli występuje), odbiorcę (jeżeli występuje) oraz unikalny identyfikator operacji.

**R10.** Aktualnego właściciela i status aktywa można zweryfikować bez głównego interfejsu aplikacji, na podstawie niezależnego źródła lub niezależnej weryfikacji podpisanej historii. Drugie API odczytujące tę samą tabelę w tej samej bazie danych nie spełnia wymagania.

*To jest celowo poziom, który można osiągnąć bez blockchaina.*

*Przykładowym rozwiązaniem może być system wykorzystujący podpisane operacje, ochronę przed replay oraz kryptograficznie weryfikowalny dziennik.*

#### Poziom 4,5

**R11.** Autorytatywny stan aktywów jest replikowany i nie istnieje wyłącznie w jednej centralnej bazie danych.

| Ścieżka A – własny system rozproszony | Ścieżka B – publiczny blockchain |
| --- | --- |
| System wykorzystuje co najmniej trzy niezależne węzły, z których każdy posiada własny trwały stan. | Autorytatywnym źródłem stanu jest publiczny blockchain. Lokalna baza aplikacji nie może być źródłem prawdy o własności aktywów. |

**R12.** Awaria pojedynczego elementu nie zatrzymuje całego systemu. Po awarii możliwe jest wykonanie nowej poprawnej operacji przez pozostałą część systemu, a po ponownym dołączeniu odłączony element otrzymuje aktualny stan bez ręcznej modyfikacji danych.

| Ścieżka A – własny system rozproszony | Ścieżka B – publiczny blockchain |
| --- | --- |
| Awaria jednego węzła nie zatrzymuje pozostałych węzłów. Po ponownym uruchomieniu odłączony węzeł automatycznie synchronizuje aktualny stan. | Niedostępność jednego punktu RPC lub dostawcy infrastruktury nie zatrzymuje aplikacji. Możliwe jest skorzystanie z niezależnego punktu dostępu do tej samej sieci i odczytanie tego samego kanonicznego stanu. |

#### Poziom 5,0

**R13.** System posiada deterministyczny mechanizm rozstrzygania konfliktujących operacji odnoszących się do tego samego stanu początkowego. Dwie poprawnie autoryzowane operacje, które nie mogą być jednocześnie prawdziwe, nie mogą obie stać się częścią kanonicznego stanu. Konflikty rozstrzyga system, a nie człowiek ani administrator.

**R14.** System osiąga jeden kanoniczny stan po rozdzieleniu i ponownym połączeniu niezależnych części systemu. Dopuszczalna jest chwilowa niedostępność części operacji albo chwilowo różne, nieostateczne widoki stanu, jednak po przywróceniu komunikacji wszystkie działające węzły lub niezależne źródła muszą wskazywać ten sam stan końcowy bez ręcznego rozstrzygania konfliktu.

| Ścieżka A – własny system rozproszony | Ścieżka B – publiczny blockchain |
| --- | --- |
| Zbieżność stanu zapewnia mechanizm synchronizacji lub konsensusu zaimplementowany przez zespół. | Zbieżność stanu może być zapewniona przez mechanizm konsensusu i finalności wykorzystywanego publicznego blockchaina. |

*Poziom 4,5 dotyczy replikacji i odporności na awarię pojedynczego elementu. Poziom 5,0 dotyczy uzgadniania stanu w obecności konfliktów oraz podziału komunikacji pomiędzy częściami systemu.*

*Własna implementacja oznacza konieczność samodzielnego zbudowania tych mechanizmów. Publiczny blockchain dostarcza je jako gotową warstwę infrastruktury.*

*Samo zapisanie hashy lub kopii danych na blockchainie nie wystarcza, jeżeli właściwy stan własności nadal jest utrzymywany i rozstrzygany przez jedną centralną bazę danych.*

*Poziom 5,0 jest powiązany z problemem partycjonowania sieci: system może preferować spójność albo dostępność podczas podziału, ale po przywróceniu komunikacji nie może pozostać w trwałym stanie split-brain.*

## Wdrożenie aplikacji do demonstracji/testów

Przed rozpoczęciem prezentacji:

1. Na zajęcia stawia się cały zespół.
2. Wszystkie elementy systemu są uruchomione.
3. Zespół przygotowuje trzech użytkowników: `Alice`, `Bob`, `Charlie`.
4. Każdy użytkownik posiada niezależne dane uwierzytelniające / klucze.
5. Stan testowy projektu jest wyczyszczony albo zespół przygotowuje osobną przestrzeń testową.
6. Zespół otwiera interfejs umożliwiający wykonywanie operacji.
7. Jeżeli projekt wykorzystuje blockchain, zespół posiada wystarczającą ilość testowych środków potrzebnych do przeprowadzenia demonstracji.
8. Wszystkie elementy potrzebne do wykonania testów muszą być przygotowane **przed rozpoczęciem oceny**.

Czas prezentacji nie służy do naprawiania konfiguracji, deployowania brakujących smart contractów ani zdobywania tokenów testowych.

## Proces oceny

Prowadzący przechodzi testy T1–T14 w podanej kolejności. Każdy test weryfikuje wymaganie o tym samym numerze. PASS oznacza spełnienie wszystkich warunków testu i wymagania. Niespełnienie dowolnego warunku, brak demonstracji lub wynik niejednoznaczny oznacza FAIL. Nie ma punktów częściowych. A1–A5 są oznaczeniami pięciu różnych aktywów testowych. Jeżeli system automatycznie nadaje identyfikatory, zespół zapisuje ich powiązanie z tymi oznaczeniami.

### T1. Utworzenie aktywa

Utworzyć aktywo A1 dla Alice. Odczytać identyfikator, właściciela i status.

PASS: A1 istnieje, należy do Alice i ma status ACTIVE.

FAIL: dowolny z powyższych warunków nie jest spełniony.

### T2. Odczyt właściciela

Podać identyfikator A1 i wywołać odczyt właściciela.

PASS: System jednoznacznie wskazuje Alice.

FAIL: dowolny z powyższych warunków nie jest spełniony.

### T3. Transfer właściciela

Alice przekazuje A1 do Bob. Odczytać stan A1.

PASS: Transfer kończy się sukcesem; Bob jest jedynym właścicielem A1, a status pozostaje ACTIVE.

FAIL: dowolny z powyższych warunków nie jest spełniony.

### T4. Transfer przez innego użytkownika

Charlie próbuje przekazać A1 do siebie. Odczytać stan A1.

PASS: Operacja jest odrzucona; A1 nadal należy do Bob i ma status ACTIVE.

FAIL: dowolny z powyższych warunków nie jest spełniony.

### T5. Wykorzystanie

Bob wykonuje REDEEM A1. Odczytać stan A1.

PASS: Operacja kończy się sukcesem; właścicielem jest Bob, a status wynosi REDEEMED.

FAIL: dowolny z powyższych warunków nie jest spełniony.

### T6. Ponowne wykorzystanie i transfer

Bob ponownie wykonuje REDEEM A1, następnie próbuje przekazać A1 do Charlie. Po każdej próbie odczytać stan.

PASS: Obie operacje są odrzucone; A1 nadal należy do Bob i ma status REDEEMED.

FAIL: dowolny z powyższych warunków nie jest spełniony.

### T7. Autoryzacja kryptograficzna

Utworzyć A2 → Alice. Pokazać miejsce przechowywania klucza po stronie użytkownika oraz sposób weryfikacji podpisu w systemie. Przesłać transfer A2 → Bob bez podpisu Alice, następnie z podpisem innego użytkownika. Po każdej próbie sprawdzić stan. Następnie Alice podpisuje transfer A2 → Bob własnym kluczem. Zachować dokładną treść operacji i autoryzację do T8.

PASS: Klucz Alice znajduje się po stronie użytkownika, poza centralną bazą i dostępem administratora. Obie nieautoryzowane próby są odrzucone i pozostawiają A2 u Alice. Transfer podpisany przez Alice kończy się sukcesem; A2 należy do Bob.

FAIL: dowolny z powyższych warunków nie jest spełniony.

### T8. Ponowne użycie autoryzacji

Przesłać ponownie dokładnie tę samą operację i autoryzację zachowaną w T7. Nie tworzyć nowego podpisu. Sprawdzić wynik i stan.

PASS: Druga próba jest odrzucona i nie tworzy kolejnego skutecznego transferu; A2 nadal należy do Bob.

FAIL: dowolny z powyższych warunków nie jest spełniony.

### T9. Historia

Utworzyć A3 → Alice, przekazać A3 z Alice do Bob, następnie z Bob do Charlie. Charlie wykonuje REDEEM A3. Wyświetlić historię A3.

PASS: Historia zawiera wszystkie cztery operacje we właściwej kolejności i wszystkie pola wymagane w R9. Końcowy stan to Charlie oraz REDEEMED.

FAIL: dowolny z powyższych warunków nie jest spełniony.

### T10. Niezależna weryfikacja

Zapisać stan A3 pokazany w aplikacji. Zamknąć główny frontend. Zweryfikować właściciela i status niezależną metodą, np. odczytem blockchaina przez RPC albo programem weryfikującym podpisaną historię.

PASS: Niezależna metoda potwierdza Charlie oraz REDEEMED. Nie jest drugim API odczytującym tę samą tabelę w tej samej bazie.

FAIL: dowolny z powyższych warunków nie jest spełniony.

### T11. Replikacja stanu

| Ścieżka A – własny system rozproszony | Ścieżka B – publiczny blockchain |
| --- | --- |
| Utworzyć A4 -> Alice. Wykonać transfer Alice -> Bob przez węzeł A, a następnie odczytać stan A4 bezpośrednio z węzłów B i C. Każdy węzeł musi korzystać z własnego trwałego stanu. | Utworzyć A4 -> Alice i wykonać transfer Alice -> Bob w publicznym blockchainie. Następnie odczytać stan kontraktu przez co najmniej dwa niezależne źródła, np. dwóch różnych dostawców RPC albo dostawcę RPC i niezależny block explorer. |

PASS: Wszystkie sprawdzane niezależne węzły lub źródła wskazują ten sam stan A4: owner = Bob, status = ACTIVE. W ścieżce A węzły nie korzystają z jednej wspólnej centralnej bazy. W ścieżce B stan odczytywany jest z blockchaina, a nie z lokalnej bazy aplikacji.

FAIL: dowolny z powyższych warunków nie jest spełniony.

### T12. Awaria pojedynczego elementu i powrót do systemu

| Ścieżka A – własny system rozproszony | Ścieżka B – publiczny blockchain |
| --- | --- |
| Zatrzymać węzeł A. Gdy A jest wyłączony, wykonać przez węzeł B transfer A4: Bob -> Charlie i potwierdzić stan przez węzeł C. Następnie ponownie uruchomić węzeł A i poczekać na jego synchronizację. | Wyłączyć lub odłączyć używany przez aplikację punkt RPC nr 1. Wykonać transfer A4: Bob -> Charlie przez niezależny punkt RPC nr 2, a następnie potwierdzić stan przez inne niezależne źródło. |

PASS: Nowa operacja zostaje wykonana mimo niedostępności jednego elementu. Końcowy stan A4 to owner = Charlie, status = ACTIVE. W ścieżce A po ponownym uruchomieniu węzeł A automatycznie synchronizuje się i wskazuje ten sam stan co B i C. W ścieżce B aplikacja może kontynuować działanie przez niezależny punkt dostępu, a niezależne źródło potwierdza ten sam stan blockchaina.

FAIL: dowolny z powyższych warunków nie jest spełniony.

### T13. Konfliktujące operacje

Utworzyć A5 -> Alice. Przed wysłaniem którejkolwiek operacji przygotować dwie poprawnie autoryzowane przez Alice operacje odnoszące się do tego samego stanu początkowego: T1: A5 -> Bob oraz T2: A5 -> Charlie. Każda operacja rozpatrywana osobno jest poprawna, ale obie nie mogą być jednocześnie częścią poprawnego stanu końcowego.

| Ścieżka A – własny system rozproszony | Ścieżka B – publiczny blockchain |
| --- | --- |
| Wysłać T1 i T2 przez dwa różne węzły systemu. | Wysłać konkurencyjne operacje przez dwa niezależne punkty RPC. Operacje mogą wykorzystywać ten sam nonce lub inny mechanizm uniemożliwiający jednoczesne zatwierdzenie obu operacji. |

PASS: Po uzgodnieniu lub finalizacji dokładnie jedna z konfliktujących operacji jest częścią kanonicznego stanu. Druga zostaje odrzucona, zastąpiona albo pozostaje nieważna. Wynik powstaje automatycznie na podstawie reguł systemu i nie wymaga ręcznego wyboru przez administratora.

FAIL: dowolny z powyższych warunków nie jest spełniony.

### T14. Partycjonowanie i zbieżność stanu

| Ścieżka A – własny system rozproszony | Ścieżka B – publiczny blockchain |
| --- | --- |
| Rozpocząć ze spójnym stanem A5 -> Alice na węzłach A, B i C. Rozdzielić komunikację na dwie części: A \| B,C. Podczas partycji przesłać T1: A5 -> Bob do węzła A oraz T2: A5 -> Charlie do węzła B. Następnie przywrócić komunikację i poczekać na zakończenie mechanizmu synchronizacji lub konsensusu. | Nie wymaga się sztucznego partycjonowania publicznej sieci. Wykorzystać konfliktujące operacje z T13, poczekać na finalizację i odczytać kanoniczny stan oraz identyfikator finalnego bloku przez co najmniej dwa niezależne źródła. |

PASS: Po zakończeniu testu wszystkie sprawdzane węzły lub niezależne źródła wskazują tego samego właściciela A5: Bob albo Charlie. Dopuszczalne jest, że podczas partycji część systemu odmawia przyjęcia operacji albo że istnieją chwilowo różne nieostateczne widoki. Niedopuszczalny jest trwały split-brain lub konieczność ręcznej ingerencji w celu wybrania poprawnego stanu.

FAIL: dowolny z powyższych warunków nie jest spełniony.

## Ustalenie oceny

Ocena wynika z najwyższego poziomu, dla którego wszystkie wymagania tego poziomu oraz wszystkich poziomów niższych uzyskały PASS.

| Spełnione wymagania | Ocena |
| --- | --- |
| Nie wszystkie R1-R6 | 2,0 |
| R1-R6 | 3,0 |
| R1-R8 | 3,5 |
| R1-R10 | 4,0 |
| R1-R12 | 4,5 |
| R1-R14 | 5,0 |

Jeżeli wymaganie wyższego poziomu uzyska PASS, ale którekolwiek wymaganie niższego poziomu uzyska FAIL, ocenę wyznacza najwyższy w pełni zaliczony poziom. Nie ma punktów częściowych.
