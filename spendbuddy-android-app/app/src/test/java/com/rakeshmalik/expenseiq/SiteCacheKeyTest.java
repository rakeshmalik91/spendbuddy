package com.rakeshmalik.expenseiq;

import com.rakeshmalik.expenseiq.webview.SiteCache;
import org.junit.Test;
import static org.junit.Assert.*;

public class SiteCacheKeyTest {

    @Test
    public void mainHtmlIgnoresRefreshQueryParameters() {
        assertEquals("index.html", SiteCache.toSafeFileName("spendbuddy.web.app", "index.html", null, true));
        assertEquals("index.html", SiteCache.toSafeFileName("spendbuddy.web.app", "/", "_refresh=1798430400000", true));
        assertEquals("index.html", SiteCache.toSafeFileName("spendbuddy.web.app", "index.html", "_refresh=999999", true));
        assertEquals("index.html", SiteCache.toSafeFileName("spendbuddy.web.app", "", "source=pwa", true));
    }

    @Test
    public void mainSiteAssetsPreserveCacheBusterVersion() {
        assertEquals("app_v_437.js", SiteCache.toSafeFileName("spendbuddy.web.app", "app.js", "v=437", true));
        assertEquals("css_components_toasts_v_23.css", SiteCache.toSafeFileName("spendbuddy.web.app", "css/components/toasts.css", "v=23", true));
    }

    @Test
    public void externalCdnAssetsAreHostPrefixedAndDoNotCollide() {
        String mainKey = SiteCache.toSafeFileName("spendbuddy.web.app", "app.js", null, true);
        String extKey = SiteCache.toSafeFileName("www.gstatic.com", "firebasejs/10.12.2/firebase-app.js", null, false);
        assertNotEquals(mainKey, extKey);
        assertTrue(extKey.startsWith("ext_www_gstatic_com_"));
        assertTrue(extKey.endsWith(".js"));
    }

    @Test
    public void longExternalUrlsAreHashedWithinFilesystemLimit() {
        String longQuery = "family=Inter:wght@300;400;500;600;700;800;900&display=swap&subset=latin,latin-ext,cyrillic,cyrillic-ext,greek,greek-ext,vietnamese";
        String key = SiteCache.toSafeFileName("fonts.googleapis.com", "css2", longQuery, false);
        assertTrue("Expected hashed filename <= 120 chars, got: " + key.length(), key.length() <= 120);
        assertTrue(key.startsWith("ext_fonts_googleapis_com_h_"));
        // Deterministic across calls
        assertEquals(key, SiteCache.toSafeFileName("fonts.googleapis.com", "css2", longQuery, false));
    }
}
