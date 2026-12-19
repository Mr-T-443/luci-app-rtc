/* SPDX-License-Identifier: GPL-2.0-or-later */
#define _GNU_SOURCE
#include "rtcd.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

struct jbuf {
	char *buf;
	size_t cap;
	size_t len;
};

#define JB_LIT(b, s) jb_raw((b), (s), sizeof(s) - 1)

uint64_t rtcd_mono_ms(void)
{
	struct timespec ts;

	if (clock_gettime(CLOCK_MONOTONIC, &ts) != 0)
		return 0;
	return (uint64_t)ts.tv_sec * 1000ULL + (uint64_t)(ts.tv_nsec / 1000000L);
}

int64_t rtcd_wall_ms(void)
{
	struct timespec ts;

	if (clock_gettime(CLOCK_REALTIME, &ts) != 0)
		return 0;
	return (int64_t)ts.tv_sec * 1000LL + (int64_t)(ts.tv_nsec / 1000000L);
}

bool ring_init(struct rtcd_state *s, uint32_t cap)
{
	if (cap < 16)
		cap = 16;
	if (cap > RTCD_MAX_HISTORY)
		cap = RTCD_MAX_HISTORY;
	s->hist = calloc(cap, sizeof(*s->hist));
	if (!s->hist)
		return false;
	s->hist_cap = cap;
	s->hist_head = 0;
	s->hist_count = 0;
	return true;
}

void ring_free(struct rtcd_state *s)
{
	free(s->hist);
	s->hist = NULL;
	s->hist_cap = 0;
	s->hist_head = 0;
	s->hist_count = 0;
}

void ring_push(struct rtcd_state *s)
{
	struct rtc_hist_entry *e;

	if (!s->hist || s->hist_cap == 0)
		return;
	e = &s->hist[s->hist_head];
	e->ts_s = (uint64_t)(s->snap.sys_wall_ms / 1000LL);
	e->temp_mc = s->snap.temp_mc;
	e->drift_ms = s->snap.drift_ms;
	e->pps_offset_us = s->snap.pps_offset_us;
	e->freq_ppb = s->snap.adj_freq_ppb;
	e->pps_ok = s->snap.pps_ok ? 1U : 0U;
	e->osf = s->snap.osf ? 1U : 0U;
	s->hist_head = (s->hist_head + 1U) % s->hist_cap;
	if (s->hist_count < s->hist_cap)
		s->hist_count++;
}

static void jb_ch(struct jbuf *b, char c)
{
	if (b->len + 1 < b->cap) {
		b->buf[b->len++] = c;
		b->buf[b->len] = '\0';
	}
}

static void jb_raw(struct jbuf *b, const char *s, size_t n)
{
	if (b->len + n >= b->cap)
		return;
	memcpy(b->buf + b->len, s, n);
	b->len += n;
	b->buf[b->len] = '\0';
}

static void jb_u64(struct jbuf *b, uint64_t v)
{
	char tmp[24];
	size_t n = 0;

	do {
		tmp[n++] = (char)('0' + (v % 10ULL));
		v /= 10ULL;
	} while (v > 0);
	while (n > 0)
		jb_ch(b, tmp[--n]);
}

static void jb_i64(struct jbuf *b, int64_t v)
{
	if (v < 0) {
		jb_ch(b, '-');
		jb_u64(b, (uint64_t)(-(v + 1)) + 1ULL);
		return;
	}
	jb_u64(b, (uint64_t)v);
}

static void jb_bool(struct jbuf *b, bool v)
{
	jb_raw(b, v ? "true" : "false", v ? 4 : 5);
}

static void jb_str(struct jbuf *b, const char *s)
{
	jb_ch(b, '"');
	while (s && *s && b->len + 3 < b->cap) {
		unsigned char c = (unsigned char)*s++;

		if (c == '"' || c == '\\') {
			jb_ch(b, '\\');
			jb_ch(b, (char)c);
		} else if (c >= 0x20 && c < 0x7f) {
			jb_ch(b, (char)c);
		}
	}
	jb_ch(b, '"');
}

static void jb_fixed3(struct jbuf *b, int32_t milli)
{
	uint32_t v, f;

	if (milli < 0) {
		jb_ch(b, '-');
		v = (uint32_t)(-(int64_t)milli);
	} else {
		v = (uint32_t)milli;
	}
	f = v % 1000U;
	jb_u64(b, v / 1000U);
	jb_ch(b, '.');
	jb_ch(b, (char)('0' + (f / 100U)));
	jb_ch(b, (char)('0' + ((f / 10U) % 10U)));
	jb_ch(b, (char)('0' + (f % 10U)));
}

static void fmt_alarm(struct jbuf *b, const struct ds3231_alarm *a)
{
	JB_LIT(b, "{\"en\":"); jb_bool(b, a->enabled);
	JB_LIT(b, ",\"flag\":"); jb_bool(b, a->triggered);
	JB_LIT(b, ",\"dy_dt\":"); jb_bool(b, a->dy_dt);
	JB_LIT(b, ",\"h\":"); jb_u64(b, a->hour);
	JB_LIT(b, ",\"m\":"); jb_u64(b, a->min);
	JB_LIT(b, ",\"s\":"); jb_u64(b, a->sec);
	JB_LIT(b, ",\"dd\":"); jb_u64(b, a->day_date);
	JB_LIT(b, ",\"mask\":"); jb_u64(b, a->mask);
	jb_ch(b, '}');
}

static void fmt_regs(struct jbuf *b, const uint8_t regs[DS3231_REG_COUNT])
{
	int i;

	jb_ch(b, '[');
	for (i = 0; i < DS3231_REG_COUNT; i++) {
		if (i > 0)
			jb_ch(b, ',');
		jb_u64(b, regs[i]);
	}
	jb_ch(b, ']');
}

static void fmt_ds3231(struct jbuf *b, const struct ds3231_snap *sn)
{
	JB_LIT(b, "\"ds3231\":{\"ok\":"); jb_bool(b, sn->i2c_ok);
	JB_LIT(b, ",\"rtc_epoch\":"); jb_i64(b, sn->rtc_epoch_s);
	JB_LIT(b, ",\"sys_ms\":"); jb_i64(b, sn->sys_wall_ms);
	JB_LIT(b, ",\"drift_ms\":"); jb_i64(b, sn->drift_ms);
	JB_LIT(b, ",\"temp_c\":"); jb_fixed3(b, sn->temp_mc);
	JB_LIT(b, ",\"aging\":"); jb_i64(b, sn->aging_offset);
	JB_LIT(b, ",\"eosc_stopped\":"); jb_bool(b, sn->eosc_stopped);
	JB_LIT(b, ",\"bbsqw\":"); jb_bool(b, sn->bbsqw);
	JB_LIT(b, ",\"conv\":"); jb_bool(b, sn->conv_busy);
	JB_LIT(b, ",\"sqw_rate\":"); jb_u64(b, sn->sqw_rate);
	JB_LIT(b, ",\"intcn\":"); jb_bool(b, sn->intcn);
	JB_LIT(b, ",\"osf\":"); jb_bool(b, sn->osf);
	JB_LIT(b, ",\"en32khz\":"); jb_bool(b, sn->en32khz);
	JB_LIT(b, ",\"busy\":"); jb_bool(b, sn->busy);
	JB_LIT(b, ",\"a1\":"); fmt_alarm(b, &sn->a1);
	JB_LIT(b, ",\"a2\":"); fmt_alarm(b, &sn->a2);
	JB_LIT(b, ",\"regs\":"); fmt_regs(b, sn->regs);
	jb_ch(b, '}');
}

static void fmt_subsystems(struct jbuf *b, const struct ds3231_snap *sn)
{
	JB_LIT(b, "\"kernel_rtc\":{\"ok\":"); jb_bool(b, sn->sysfs_rtc_ok);
	JB_LIT(b, ",\"name\":"); jb_str(b, sn->rtc_name);
	JB_LIT(b, ",\"hctosys\":"); jb_bool(b, sn->hctosys);
	JB_LIT(b, ",\"max_freq\":"); jb_u64(b, sn->max_user_freq);
	JB_LIT(b, "},\"pps\":{\"ok\":"); jb_bool(b, sn->pps_ok);
	JB_LIT(b, ",\"alive\":"); jb_bool(b, sn->pps_alive);
	JB_LIT(b, ",\"name\":"); jb_str(b, sn->pps_name);
	JB_LIT(b, ",\"sec\":"); jb_i64(b, sn->pps_sec);
	JB_LIT(b, ",\"nsec\":"); jb_i64(b, sn->pps_nsec);
	JB_LIT(b, ",\"seq\":"); jb_u64(b, sn->pps_seq);
	JB_LIT(b, ",\"offset_us\":"); jb_i64(b, sn->pps_offset_us);
	JB_LIT(b, "},\"ntp\":{\"ok\":"); jb_bool(b, sn->ntp_ok);
	JB_LIT(b, ",\"synced\":"); jb_bool(b, sn->ntp_synced);
	JB_LIT(b, ",\"freq_ppm\":"); jb_fixed3(b, sn->adj_freq_ppb);
	JB_LIT(b, ",\"offset_us\":"); jb_i64(b, sn->adj_offset_us);
	JB_LIT(b, ",\"esterr_us\":"); jb_i64(b, sn->adj_esterr_us);
	JB_LIT(b, ",\"maxerr_us\":"); jb_i64(b, sn->adj_maxerr_us);
	JB_LIT(b, ",\"status\":"); jb_i64(b, sn->adj_status);
	JB_LIT(b, "},\"eeprom\":{\"ok\":"); jb_bool(b, sn->eeprom_ok);
	JB_LIT(b, ",\"size\":"); jb_u64(b, sn->eeprom_size);
	JB_LIT(b, ",\"used\":"); jb_u64(b, sn->eeprom_used);
	JB_LIT(b, ",\"crc32\":"); jb_u64(b, sn->eeprom_crc32);
	jb_ch(b, '}');
}

size_t ring_format_state_json(const struct rtcd_state *s, uint64_t now_ms, char *buf, size_t cap)
{
	struct jbuf b = { buf, cap, 0 };
	uint64_t up_s = (now_ms >= s->st.start_mono_ms) ? ((now_ms - s->st.start_mono_ms) / 1000ULL) : 0ULL;

	if (!buf || cap < 64)
		return 0;
	buf[0] = '\0';
	JB_LIT(&b, "{\"ok\":"); jb_bool(&b, s->snap.i2c_ok || s->snap.sysfs_rtc_ok);
	JB_LIT(&b, ",\"now_ms\":"); jb_i64(&b, rtcd_wall_ms());
	JB_LIT(&b, ",\"i2c_bus\":"); jb_i64(&b, s->cfg.i2c_bus);
	JB_LIT(&b, ",\"i2c_addr\":"); jb_i64(&b, s->cfg.i2c_addr);
	JB_LIT(&b, ",\"rtc_dev\":"); jb_str(&b, s->cfg.rtc_dev);
	JB_LIT(&b, ",\"poll_s\":"); jb_u64(&b, s->cfg.poll_s);
	JB_LIT(&b, ",\"auto_sync_s\":"); jb_u64(&b, s->cfg.auto_sync_s);
	JB_LIT(&b, ",\"history_count\":"); jb_u64(&b, s->hist_count);
	JB_LIT(&b, ",\"history_cap\":"); jb_u64(&b, s->hist_cap);
	JB_LIT(&b, ",\"daemon\":{\"up_s\":"); jb_u64(&b, up_s);
	JB_LIT(&b, ",\"polls\":"); jb_u64(&b, s->st.polls);
	JB_LIT(&b, ",\"i2c_err\":"); jb_u64(&b, s->st.i2c_err);
	JB_LIT(&b, ",\"syncs_ok\":"); jb_u64(&b, s->st.syncs_ok);
	JB_LIT(&b, ",\"syncs_err\":"); jb_u64(&b, s->st.syncs_err);
	JB_LIT(&b, ",\"last_sync_s\":"); jb_u64(&b, s->st.last_sync_wall_s);
	JB_LIT(&b, ",\"actions\":"); jb_u64(&b, s->st.actions);
	JB_LIT(&b, "},");
	fmt_ds3231(&b, &s->snap);
	jb_ch(&b, ',');
	fmt_subsystems(&b, &s->snap);
	JB_LIT(&b, "}\n");
	return b.len;
}

static void fmt_hist_row(struct jbuf *b, const struct rtc_hist_entry *e, bool json_wrap)
{
	if (json_wrap) {
		jb_ch(b, '[');
		jb_u64(b, e->ts_s); jb_ch(b, ',');
		jb_fixed3(b, e->temp_mc); jb_ch(b, ',');
		jb_i64(b, e->drift_ms); jb_ch(b, ',');
		jb_i64(b, e->pps_offset_us); jb_ch(b, ',');
		jb_fixed3(b, e->freq_ppb); jb_ch(b, ',');
		jb_u64(b, e->pps_ok); jb_ch(b, ',');
		jb_u64(b, e->osf);
		jb_ch(b, ']');
		return;
	}
	JB_LIT(b, "{\"ts\":"); jb_u64(b, e->ts_s);
	JB_LIT(b, ",\"temp_c\":"); jb_fixed3(b, e->temp_mc);
	JB_LIT(b, ",\"drift_ms\":"); jb_i64(b, e->drift_ms);
	JB_LIT(b, ",\"pps_offset_us\":"); jb_i64(b, e->pps_offset_us);
	JB_LIT(b, ",\"freq_ppm\":"); jb_fixed3(b, e->freq_ppb);
	JB_LIT(b, ",\"pps_ok\":"); jb_u64(b, e->pps_ok);
	JB_LIT(b, ",\"osf\":"); jb_u64(b, e->osf);
	JB_LIT(b, "}\n");
}

static void append_hist_rows(struct jbuf *b, const struct rtcd_state *s,
			     uint32_t cnt, bool json_wrap)
{
	uint32_t start = (s->hist_head + s->hist_cap - cnt) % s->hist_cap;
	uint32_t i;

	for (i = 0; i < cnt && b->len + 128 < b->cap; i++) {
		if (json_wrap && i > 0)
			jb_ch(b, ',');
		fmt_hist_row(b, &s->hist[(start + i) % s->hist_cap], json_wrap);
	}
}

size_t ring_format_history(const struct rtcd_state *s, uint32_t limit, bool json_wrap,
			   char *buf, size_t cap)
{
	struct jbuf b = { buf, cap, 0 };
	uint32_t cnt = (limit > 0 && limit < s->hist_count) ? limit : s->hist_count;

	if (!buf || cap < 32)
		return 0;
	buf[0] = '\0';
	if (json_wrap)
		JB_LIT(&b, "{\"samples\":[");
	if (s->hist && cnt > 0)
		append_hist_rows(&b, s, cnt, json_wrap);
	if (json_wrap)
		JB_LIT(&b, "]}\n");
	return b.len;
}
