# luci-app-rtc

Native OpenWrt 25.12 LuCI application and zero-dependency C11 daemon (`rtcd`) for **Maxim/Analog Devices DS3231** I2C hardware RTC modules (such as ZS-042), including **1 Hz SQW/PPS** discipline monitoring and **AT24C32 4 KiB I2C EEPROM** inspection.

## Features

* **Direct DS3231 I2C Register Telemetry (`rtcd`, C11):** Reads all 19 DS3231 registers (`0x00`–`0x12`) directly via `/dev/i2c-N` (`I2C_SLAVE_FORCE`), decoding BCD UTC time, live RTC-vs-System drift, 0.25 °C TCXO die temperature, signed Aging Offset (`-128..+127`, ~0.1 ppm/LSB), Oscillator Stop Flag (`OSF` battery health), `EOSC`, `BBSQW`, `SQW` rate (`1 Hz` / `1.024 kHz` / `4.096 kHz` / `8.192 kHz`), `INTCN`, `EN32kHz`, `BSY`, and Alarm 1 / Alarm 2 state.
* **1 Hz PPS & Kernel NTP Discipline:** Reads `/sys/class/pps/pps0/assert` (sequence counter + sub-second phase offset) and Linux `adjtimex()` (frequency trim ppm, offset, estimated/max error, sync state) with zero shell subprocesses.
* **AT24C32 4 KiB EEPROM Inspector:** Reports capacity, non-`0xFF` byte usage, whole-chip CRC32, and provides a read-only paginated 256-byte hex + ASCII viewer.
* **Zero Flash Wear & Native LuCI 25.12 UI:** Stores all telemetry history strictly in RAM (`/var/run/rtc/state.json` + in-RAM ring buffer), obeys OpenWrt's global LuCI refresh interval (`L.env.pollinterval` + top-bar Auto Refresh when `ui_refresh_s = 0`), provides a **Status → Overview** widget (`26_rtc.js`), and includes a full tabbed **Status → Hardware RTC** dashboard & UCI configuration page.

* **Complete Chrony NTP / NTS Monitoring & Client Lookup (`Status → Hardware RTC → Chrony NTP / NTS`):** Full real-time visibility into `chronyc tracking`, `activity`, `serverstats`, merged `sources` + `sourcestats` + `authdata` (NTS keys/cookies) + `selectdata`, per-peer `ntpdata`, `/var/log/chrony/tracking.log`-bootstrapped Live Charts, safe `chronyc` controls (`burst`, `refresh`, `reload sources`, `cyclelogs`, guarded `makestep`), and an interactive **Connected Clients Lookup** resolving client IPs to hostnames, MACs, and interfaces via DHCP leases, `/etc/hosts`, ARP, and `luci-rpc` host hints.

## Verification

```sh
make audit
```

Runs ASan/UBSan + release C tests (`tests/test-rtcd.py`), Node LuCI view tests (`tests/test-views.cjs`), `sh -n`, JSON validation, `actionlint`, `cppcheck`, and `lizard -C 10`.

---

## License & Credits

Repository license: **`GPL-2.0-or-later`** (see [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE)).

### Reusing This Repository
If you fork, redistribute, or bundle `luci-app-rtc` in firmware or packages, please keep all copyright and license notices intact (required under GPL-2.0) and credit **Mr-T-443** with a link to [`Mr-T-443/luci-app-rtc`](https://github.com/Mr-T-443/luci-app-rtc) and any issues or discussions you reference.

### Credits
- **[OpenWrt](https://github.com/openwrt/openwrt)** & **[LuCI](https://github.com/openwrt/luci)** — OpenWrt 25.12 `ucode`, `rpcd`, and JS UI framework.
