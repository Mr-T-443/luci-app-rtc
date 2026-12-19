#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-2.0-or-later
"""End-to-end test suite for rtcd (mock DS3231 registers, PPS, sysfs RTC, AT24C32 EEPROM, IPC actions)."""
import json
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path


def bcd(v: int) -> int:
    return ((v // 10) << 4) | (v % 10)


def make_ds3231_regs(epoch_s: int, temp_c: float = 49.75, aging: int = 0, ctrl: int = 0x00, stat: int = 0x08) -> bytes:
    tm = time.gmtime(epoch_s)
    r = bytearray(19)
    r[0] = bcd(tm.tm_sec)
    r[1] = bcd(tm.tm_min)
    r[2] = bcd(tm.tm_hour)
    r[3] = tm.tm_wday + 1
    r[4] = bcd(tm.tm_mday)
    r[5] = bcd(tm.tm_mon)
    r[6] = bcd(tm.tm_year % 100)
    r[0x0E] = ctrl
    r[0x0F] = stat
    r[0x10] = aging & 0xFF
    q = int(round(temp_c * 4))
    raw_t = (q << 6) & 0xFFFF
    r[0x11] = (raw_t >> 8) & 0xFF
    r[0x12] = raw_t & 0xFF
    return bytes(r)


def run_ctl(binary: str, sock: Path, req: str) -> str:
    return subprocess.check_output([binary, "-C", str(sock), req], text=True, timeout=5)


def main() -> int:
    if len(sys.argv) < 2:
        print("usage: test-rtcd.py <rtcd-binary>", file=sys.stderr)
        return 2
    binary = sys.argv[1]

    with tempfile.TemporaryDirectory() as td:
        base = Path(td)
        st_dir = base / "run"
        mock = base / "sysmock"
        (mock / "sys/class/rtc/rtc0").mkdir(parents=True)
        (mock / "sys/class/pps/pps0").mkdir(parents=True)
        (mock / "sys/bus/i2c/devices/0-0057").mkdir(parents=True)

        now_s = int(time.time())
        (mock / "mock_ds3231.bin").write_bytes(make_ds3231_regs(now_s, temp_c=49.75, aging=-3, ctrl=0x00, stat=0x88))
        (mock / "sys/class/rtc/rtc0/name").write_text("rtc-ds1307 0-0068\n")
        (mock / "sys/class/rtc/rtc0/hctosys").write_text("1\n")
        (mock / "sys/class/rtc/rtc0/max_user_freq").write_text("64\n")
        (mock / "sys/class/rtc/rtc0/since_epoch").write_text(f"{now_s}\n")
        (mock / "sys/class/pps/pps0/name").write_text("pps.-1\n")
        (mock / "sys/class/pps/pps0/assert").write_text(f"{now_s}.995130075#4001\n")
        ee = bytearray([0xFF] * 4096)
        ee[0:8] = b"DS3231OK"
        (mock / "sys/bus/i2c/devices/0-0057/eeprom").write_bytes(bytes(ee))

        proc = subprocess.Popen(
            [binary, "-R", str(mock), "-s", str(st_dir), "-p", "1", "-H", "32", "-S", "0"],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        sock = st_dir / "rtcd.sock"
        state = st_dir / "state.json"
        try:
            for _ in range(50):
                if sock.exists() and state.exists():
                    break
                time.sleep(0.02)
            assert sock.exists() and state.exists(), "rtcd failed to initialize"

            st = json.loads(state.read_text(encoding="utf-8"))
            assert st["ok"] is True
            assert st["ds3231"]["ok"] is True and abs(st["ds3231"]["temp_c"] - 49.75) < 0.01
            assert st["ds3231"]["aging"] == -3 and st["ds3231"]["osf"] is True
            assert st["pps"]["ok"] is True and st["pps"]["seq"] == 4001
            assert st["eeprom"]["ok"] is True and st["eeprom"]["size"] == 4096 and st["eeprom"]["used"] == 8
            print("  [PASS] DS3231 registers, TCXO temp, PPS assert & AT24C32 EEPROM metadata")

            # Actions: clear OSF, set aging, set ctrl, set alarm, force conv, sync sys->rtc
            r1 = json.loads(run_ctl(binary, sock, "clear_osf"))
            assert r1["ok"] is True
            r2 = json.loads(run_ctl(binary, sock, "set_aging 12"))
            assert r2["ok"] is True
            r3 = json.loads(run_ctl(binary, sock, "set_ctrl 0 0 1 1 0"))
            assert r3["ok"] is True
            r4 = json.loads(run_ctl(binary, sock, "set_alarm 1 1 6 30 0 1 0 8"))
            assert r4["ok"] is True
            r5 = json.loads(run_ctl(binary, sock, "force_conv"))
            assert r5["ok"] is True
            r6 = json.loads(run_ctl(binary, sock, "sync_sys_to_rtc force"))
            assert r6["ok"] is True

            st2 = json.loads(run_ctl(binary, sock, "status"))
            assert st2["ds3231"]["osf"] is False
            assert st2["ds3231"]["aging"] == 12
            assert st2["ds3231"]["bbsqw"] is True and st2["ds3231"]["en32khz"] is False
            assert st2["ds3231"]["a1"]["en"] is True and st2["ds3231"]["a1"]["h"] == 6 and st2["ds3231"]["a1"]["m"] == 30
            print("  [PASS] IPC control actions (clear_osf, set_aging, set_ctrl, set_alarm, force_conv, sync)")

            # History, JSONL export & EEPROM page read
            hist = json.loads(run_ctl(binary, sock, "history 16"))
            assert len(hist["samples"]) >= 2
            exp = run_ctl(binary, sock, "export 16").strip().splitlines()
            assert len(exp) >= 2 and "temp_c" in json.loads(exp[0])
            ee_pg = json.loads(run_ctl(binary, sock, "eeprom 0 32"))
            assert ee_pg["ok"] is True and ee_pg["hex"].startswith("4453333233314f4b")
            print("  [PASS] history ring, JSONL export & AT24C32 hex page read")
        finally:
            proc.send_signal(signal.SIGTERM)
            rc = proc.wait(timeout=5)
            err = proc.stderr.read().decode("utf-8", "replace")
            assert rc == 0, f"rc={rc}, stderr={err}"
            assert "ERROR: AddressSanitizer" not in err and "runtime error:" not in err, err
            print("  [PASS] clean SIGTERM shutdown (0 leaks / 0 sanitizer errors)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
