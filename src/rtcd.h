/* SPDX-License-Identifier: GPL-2.0-or-later */
#ifndef RTCD_H
#define RTCD_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define RTCD_MAX_HISTORY    1800
#define RTCD_DEF_HISTORY    300
#define RTCD_MAX_CLIENTS    8
#define RTCD_STATE_CAP      65536
#define RTCD_STR_MED        64
#define RTCD_DIR_MAX        88
#define RTCD_PATH_MAX       108
#define DS3231_REG_COUNT    19

struct rtcd_cfg {
	int i2c_bus;
	int i2c_addr;
	char rtc_dev[RTCD_STR_MED];
	char rtc_sys[RTCD_STR_MED];
	char pps_sys[RTCD_STR_MED];
	char eeprom_path[RTCD_PATH_MAX];
	char state_dir[RTCD_DIR_MAX];
	char sock_path[RTCD_PATH_MAX];
	char state_path[RTCD_PATH_MAX];
	char state_tmp[RTCD_PATH_MAX];
	char sys_root[RTCD_DIR_MAX];
	uint32_t poll_s;
	uint32_t history_cap;
	uint32_t auto_sync_s;
	bool apply_hw;
	bool eosc_enable;
	bool bbsqw;
	bool intcn;
	bool en32khz;
	int sqw_rate;      /* 0=1Hz, 1=1024Hz, 2=4096Hz, 3=8192Hz */
	int aging_offset;  /* -128..127 */
};

struct ds3231_alarm {
	bool enabled;
	bool triggered;
	bool dy_dt;        /* true=day of week, false=date of month */
	uint8_t sec;
	uint8_t min;
	uint8_t hour;
	uint8_t day_date;
	uint8_t mask;      /* A1M4..A1M1 (4 bits) or A2M4..A2M2 (3 bits) */
};

struct ds3231_snap {
	bool i2c_ok;
	uint8_t regs[DS3231_REG_COUNT];
	int64_t rtc_epoch_s;
	int64_t sys_wall_ms;
	int32_t drift_ms;
	int32_t temp_mc;
	int32_t hwmon_temp_mc;
	bool hwmon_ok;
	int8_t aging_offset;
	bool eosc_stopped;
	bool bbsqw;
	bool conv_busy;
	uint8_t sqw_rate;
	bool intcn;
	bool osf;
	bool en32khz;
	bool busy;
	struct ds3231_alarm a1;
	struct ds3231_alarm a2;

	bool sysfs_rtc_ok;
	char rtc_name[48];
	bool hctosys;
	uint32_t max_user_freq;

	bool pps_ok;
	char pps_name[32];
	int64_t pps_sec;
	int32_t pps_nsec;
	uint64_t pps_seq;
	int32_t pps_offset_us;
	bool pps_alive;
	uint64_t prev_pps_seq;

	bool ntp_ok;
	bool ntp_synced;
	int32_t adj_freq_ppb;
	int32_t adj_offset_us;
	int32_t adj_esterr_us;
	int32_t adj_maxerr_us;
	int32_t adj_status;

	bool eeprom_ok;
	uint32_t eeprom_size;
	uint32_t eeprom_used;
	uint32_t eeprom_crc32;
};

struct rtc_hist_entry {
	uint64_t ts_s;
	int32_t temp_mc;
	int32_t drift_ms;
	int32_t pps_offset_us;
	int32_t freq_ppb;
	uint8_t pps_ok;
	uint8_t osf;
};

struct rtcd_stats {
	uint64_t start_mono_ms;
	uint64_t last_poll_mono_ms;
	uint64_t last_sync_mono_ms;
	uint64_t last_sync_wall_s;
	uint64_t polls;
	uint64_t i2c_err;
	uint64_t syncs_ok;
	uint64_t syncs_err;
	uint64_t actions;
	uint64_t state_writes;
};

struct ipc_client {
	int fd;
	char req[1024];
	size_t req_len;
	uint64_t deadline_ms;
};

struct rtcd_state {
	struct rtcd_cfg cfg;
	struct ds3231_snap snap;
	struct rtcd_stats st;
	int unix_fd;
	bool state_dirty;
	uint32_t eeprom_poll_div;
	struct rtc_hist_entry *hist;
	uint32_t hist_cap;
	uint32_t hist_head;
	uint32_t hist_count;
	struct ipc_client clients[RTCD_MAX_CLIENTS];
};

/* ring.c */
uint64_t rtcd_mono_ms(void);
int64_t rtcd_wall_ms(void);
bool ring_init(struct rtcd_state *s, uint32_t cap);
void ring_free(struct rtcd_state *s);
void ring_push(struct rtcd_state *s);
size_t ring_format_state_json(const struct rtcd_state *s, uint64_t now_ms, char *buf, size_t cap);
size_t ring_format_history(const struct rtcd_state *s, uint32_t limit, bool json_wrap,
			   char *buf, size_t cap);

/* ds3231.c */
void ds3231_poll(struct rtcd_state *s, uint64_t now_ms);
bool ds3231_apply_cfg(struct rtcd_state *s, char *msg, size_t mcap);
bool ds3231_sync_sys_to_rtc(struct rtcd_state *s, bool force, char *msg, size_t mcap);
bool ds3231_sync_rtc_to_sys(struct rtcd_state *s, bool force, char *msg, size_t mcap);
bool ds3231_force_conv(struct rtcd_state *s, char *msg, size_t mcap);
bool ds3231_clear_flags(struct rtcd_state *s, bool osf, bool a1, bool a2, char *msg, size_t mcap);
bool ds3231_set_aging(struct rtcd_state *s, int offset, char *msg, size_t mcap);
bool ds3231_set_ctrl(struct rtcd_state *s, int sqw_rate, bool intcn, bool bbsqw,
		     bool eosc_enable, bool en32khz, char *msg, size_t mcap);
bool ds3231_set_alarm(struct rtcd_state *s, int which, bool enable, int hour, int min,
		      int sec, int day_date, bool dy_dt, int mask, char *msg, size_t mcap);
size_t ds3231_read_eeprom_page_json(const struct rtcd_state *s, uint32_t offset,
				    uint32_t len, char *buf, size_t cap);

/* ipc.c */
bool ipc_init(struct rtcd_state *s);
void ipc_close(struct rtcd_state *s);
bool ipc_write_state_file(struct rtcd_state *s, uint64_t now_ms);
void ipc_accept_client(struct rtcd_state *s, uint64_t now_ms);
void ipc_handle_client(struct rtcd_state *s, int idx, uint64_t now_ms);
void ipc_expire_clients(struct rtcd_state *s, uint64_t now_ms);
int ipc_client_run(const char *sock_path, const char *request);

#endif
