include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-rtc
PKG_VERSION:=1.0.0
PKG_RELEASE:=2
PKG_LICENSE:=GPL-2.0-or-later

include $(INCLUDE_DIR)/package.mk

define Package/rtcd
  SECTION:=utils
  CATEGORY:=Utilities
  TITLE:=Direct I2C DS3231 Hardware RTC, 1Hz PPS & AT24C32 EEPROM telemetry and control daemon
  DEPENDS:=
endef

define Package/rtcd/conffiles
/etc/config/rtc
endef

define Package/luci-app-rtc
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=3. Applications
  TITLE:=LuCI interface for DS3231 Hardware RTC, PPS discipline & AT24C32 EEPROM
  DEPENDS:=+rtcd +rpcd +rpcd-mod-ucode +luci-base
  PKGARCH:=all
endef

define Build/Prepare
	mkdir -p $(PKG_BUILD_DIR)
	$(CP) $(CURDIR)/../src/* $(PKG_BUILD_DIR)/
endef

define Build/Compile
	$(TARGET_CC) $(TARGET_CFLAGS) -std=c11 -O2 -flto=auto -ftree-vectorize -Wall -Wextra -Werror \
		-ffunction-sections -fdata-sections \
		$(PKG_BUILD_DIR)/main.c \
		$(PKG_BUILD_DIR)/ds3231.c \
		$(PKG_BUILD_DIR)/ring.c \
		$(PKG_BUILD_DIR)/ipc.c \
		$(TARGET_LDFLAGS) -flto=auto -Wl,--gc-sections \
		-o $(PKG_BUILD_DIR)/rtcd
endef

define Package/rtcd/install
	$(INSTALL_DIR) $(1)/usr/sbin $(1)/etc/config $(1)/etc/init.d
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/rtcd $(1)/usr/sbin/rtcd
	$(INSTALL_CONF) $(CURDIR)/../root/etc/config/rtc $(1)/etc/config/rtc
	$(INSTALL_BIN) $(CURDIR)/../root/etc/init.d/rtcd $(1)/etc/init.d/rtcd
endef

define Package/luci-app-rtc/install
	$(INSTALL_DIR) $(1)/usr/share/rpcd/ucode $(1)/usr/share/rpcd/acl.d $(1)/usr/share/luci/menu.d
	$(INSTALL_DIR) $(1)/www/luci-static/resources/view/status/rtc $(1)/www/luci-static/resources/view/status/include
	$(INSTALL_DATA) $(CURDIR)/../root/usr/share/rpcd/ucode/luci.rtc $(1)/usr/share/rpcd/ucode/luci.rtc
	$(INSTALL_DATA) $(CURDIR)/../root/usr/share/rpcd/acl.d/luci-app-rtc.json $(1)/usr/share/rpcd/acl.d/luci-app-rtc.json
	$(INSTALL_DATA) $(CURDIR)/../root/usr/share/luci/menu.d/luci-app-rtc.json $(1)/usr/share/luci/menu.d/luci-app-rtc.json
	$(INSTALL_DATA) $(CURDIR)/../htdocs/luci-static/resources/view/status/rtc/dashboard.js $(1)/www/luci-static/resources/view/status/rtc/dashboard.js
	$(INSTALL_DATA) $(CURDIR)/../htdocs/luci-static/resources/view/status/rtc/chrony.js $(1)/www/luci-static/resources/view/status/rtc/chrony.js
	$(INSTALL_DATA) $(CURDIR)/../htdocs/luci-static/resources/view/status/rtc/rtc.css $(1)/www/luci-static/resources/view/status/rtc/rtc.css
	$(INSTALL_DATA) $(CURDIR)/../htdocs/luci-static/resources/view/status/rtc/config.js $(1)/www/luci-static/resources/view/status/rtc/config.js
	$(INSTALL_DATA) $(CURDIR)/../htdocs/luci-static/resources/view/status/include/26_rtc.js $(1)/www/luci-static/resources/view/status/include/26_rtc.js
endef

define Package/luci-app-rtc/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] && exit 0
rm -f /tmp/luci-indexcache* /tmp/luci-modulecache/* 2>/dev/null || true
/etc/init.d/rpcd reload 2>/dev/null || true
exit 0
endef

$(eval $(call BuildPackage,rtcd))
$(eval $(call BuildPackage,luci-app-rtc))
