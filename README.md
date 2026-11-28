# luci-app-internet-detector (Koka edition)

Форк [gSpotx2f/luci-app-internet-detector](https://github.com/gSpotx2f/luci-app-internet-detector):
тот же демон, но своя сводная страница статуса в стиле темы Koka.

## Что добавлено к оригиналу

- **Страница «Статус → Интернет»** — сводка в одном экране:
  - большая плашка статуса (интернет есть / нет) и состояние демона;
  - ping до `1.1.1.1` с задержкой;
  - проверка DNS (`nslookup openwrt.org 127.0.0.1`) и время ответа;
  - VPN: все интерфейсы `wireguard` / `amneziawg` из UCI со статусом
    «поднят / лежит», плюс ZeroTier (`online`, адрес узла);
  - Wi-Fi: активные радио — SSID, диапазон, канал, количество клиентов.
- **Свои иконки** для каждой группы: глобус (интернет), молния (DNS),
  щит с галочкой (VPN), волны (Wi-Fi) — тонкая линия 1.8 px, тот же стиль,
  что у иконок интерфейсов темы; цвет — акценты темы (`--fs-accent`,
  `--fs-good`, `--fs-warn`, `#38bdf8`).
- **Быстрые действия**: «Проверить сейчас» (пинает `UIPoll` у демона),
  «Перезапустить WAN» (`ifup wan`), «Перезапустить Wi-Fi» (`wifi reload`),
  «Перезапустить детектор».
- Автообновление статуса демона раз в 10 секунд.

Настройки самого детектора остаются на прежней странице
`Службы → Internet Detector` — она не менялась.

## Установка (apk, OpenWrt >= 25.12)

```sh
apk add --allow-untrusted luci-app-internet-detector-2026.11.28-r1.apk
```

Пакет называется так же, как штатный (`luci-app-internet-detector`), и
версия выше — поэтому это обычное обновление, пути не конфликтуют.
Демон `internet-detector` ставится из фида и остаётся как есть.

## Установка (opkg, OpenWrt <= 24.10)

```sh
opkg install luci-app-internet-detector_2026.11.28-r1_all.ipk
```

## Сборка пакетов без SDK

```sh
python3 scripts/build-packages.py --version 2026.11.28-r1
```

Результат в `dist/`: `.ipk`, `.apk` и ключ подписи `*.rsa.pub`.

## Права

В ACL добавлен `exec` только на конкретные пути: `ping`, `nslookup`, `uci`,
`ip`, `ubus`, `iwinfo`, `ifup`, `wifi`, `/etc/init.d/internet-detector`,
`zerotier-cli` — иначе `fs.exec` из LuCI не сработает.

## Лицензия

Как у оригинала (см. LICENSE).
