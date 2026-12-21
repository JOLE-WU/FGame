import UIKit
import WebKit
import Capacitor

// MARK: - FGame OAuth auto-link
//
// Native apps (Heybox / Heroic / Legendary) can finish an Epic or GOG login
// without making the user copy an authorization code, because an embedded
// WKWebView can observe navigations and page content. A normal web page
// cannot (Epic sends X-Frame-Options: SAMEORIGIN + COOP: same-origin and
// never postMessages the code to its opener) — that is exactly why the
// original web build asked for a paste.
//
// Flow:
//   JS -> fgame://oauth?platform=epic&url=<login URL>       (deep link)
//   AppDelegate presents FGAMEOAuthViewController (WKWebView)
//   injected detector script reads the code on the platform's success page
//   -> fgame://oauth-code?platform=...&code=... (intercepted navigation)
//   -> NotificationCenter -> evaluateJavaScript in the Capacitor WebView
//   -> window 'fgameOAuthCode' event -> auth-bridge.ts calls epicLogin/gogLogin
//
// All native code lives in AppDelegate.swift, which the Capacitor template
// already references in the Xcode project. No .pbxproj editing is needed.

extension Notification.Name {
    static let fgameOAuthCode = Notification.Name("fgameOAuthCode")
    static let fgameClaimResult = Notification.Name("fgameClaimResult")
}

private func fgameFindWebView(_ view: UIView) -> WKWebView? {
    if let w = view as? WKWebView { return w }
    for sub in view.subviews {
        if let w = fgameFindWebView(sub) { return w }
    }
    return nil
}

/// The script injected into the login WebView. It polls the current URL and
/// document, extracts the authorization code, and navigates to the fgame
/// deep-link scheme, which we cancel in decidePolicyForNavigationAction.
private func fgameDetectorScript(platform: String) -> String {
    let p = platform.replacingOccurrences(of: "'", with: "")
    return """
    (function () {
      var PLATFORM = '\(p)';
      var reported = false;
      function report(payload) {
        if (reported || !payload || payload.length < 8) return;
        reported = true;
        window.location.href = 'fgame://oauth-code?platform=' + encodeURIComponent(PLATFORM) +
          '&code=' + encodeURIComponent(payload);
      }
      function check() {
        if (reported) return;
        try {
          var href = window.location.href || '';
          var body = (document.body && document.body.innerText) || '';
          // Prefer the FULL success-page URL. The server parses code= out of
          // it and accepts any code alphabet — GOG codes are base64-ish and
          // may contain + / = (extracting the bare code here used to get it
          // rejected downstream as "没有读到授权码").
          if (/[?&]code=/.test(href)) { report(href); return; }
          // Epic renders {"authorizationCode":"..."} as JSON text.
          var m = body.match(/"authorizationCode"\\s*:\\s*"([^"]+)"/);
          if (m && m[1]) { report(m[1]); return; }
        } catch (e) {}
        setTimeout(check, 400);
      }
      setTimeout(check, 300);
    })();
    """
}

final class FGAMEOAuthViewController: UIViewController, WKNavigationDelegate {
    private let platform: String
    private let startURL: URL
    private var webView: WKWebView!

    init(platform: String, url: URL) {
        self.platform = platform
        self.startURL = url
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 0.043, green: 0.063, blue: 0.149, alpha: 1)

        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        let script = WKUserScript(
            source: fgameDetectorScript(platform: platform),
            injectionTime: .atDocumentEnd,
            forMainFrameOnly: true
        )
        config.userContentController.addUserScript(script)

        webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        webView.translatesAutoresizingMaskIntoConstraints = false
        webView.allowsBackForwardNavigationGestures = true

        let bar = UIView()
        bar.translatesAutoresizingMaskIntoConstraints = false
        bar.backgroundColor = UIColor(red: 0.043, green: 0.063, blue: 0.149, alpha: 1)
        let title = UILabel()
        title.translatesAutoresizingMaskIntoConstraints = false
        title.text = platform == "gog" ? "登录 GOG" : "登录 Epic Games"
        title.textColor = .white
        title.font = .boldSystemFont(ofSize: 15)
        let close = UIButton(type: .system)
        close.translatesAutoresizingMaskIntoConstraints = false
        close.setTitle("取消", for: .normal)
        close.setTitleColor(.white, for: .normal)
        close.titleLabel?.font = .systemFont(ofSize: 15, weight: .semibold)
        close.addTarget(self, action: #selector(closeTapped), for: .touchUpInside)

        view.addSubview(bar)
        bar.addSubview(title)
        bar.addSubview(close)
        view.addSubview(webView)

        NSLayoutConstraint.activate([
            bar.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            bar.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            bar.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            bar.heightAnchor.constraint(equalToConstant: 48),
            title.centerYAnchor.constraint(equalTo: bar.centerYAnchor),
            title.leadingAnchor.constraint(equalTo: bar.leadingAnchor, constant: 18),
            close.centerYAnchor.constraint(equalTo: bar.centerYAnchor),
            close.trailingAnchor.constraint(equalTo: bar.trailingAnchor, constant: -18),
            webView.topAnchor.constraint(equalTo: bar.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            webView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])

        webView.load(URLRequest(url: startURL))
    }

    @objc private func closeTapped() {
        dismiss(animated: true)
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        if let url = navigationAction.request.url,
           url.scheme == "fgame",
           url.host == "oauth-code" {
            let comps = URLComponents(url: url, resolvingAgainstBaseURL: false)
            let items = comps?.queryItems ?? []
            let platform = items.first(where: { $0.name == "platform" })?.value ?? "epic"
            let code = items.first(where: { $0.name == "code" })?.value ?? ""
            if !code.isEmpty {
                NotificationCenter.default.post(
                    name: .fgameOAuthCode,
                    object: nil,
                    userInfo: ["platform": platform, "code": code]
                )
            }
            decisionHandler(.cancel)
            dismiss(animated: true)
            return
        }
        decisionHandler(.allow)
    }
}


// MARK: - FGame Epic one-tap claim (Heybox-style)
//
// Epic's 0-cost checkout lives on store.epicgames.com behind a Cloudflare
// gate that rejects datacenter IPs and launcher tokens. The only reliable
// way to claim — the one Heybox/Heroic use — is a real browser session:
// an embedded WKWebView sharing the system cookie jar (so an Epic login in
// the OAuth view counts here too), navigated to the purchase deep link,
// where we click through the 0-order exactly like a human.
//
// Flow:
//   JS -> fgame://claim?payload=<base64 JSON:{offers:[{namespace,offerId,title}]}>
//   AppDelegate presents FGameClaimViewController (WKWebView, .default store)
//   WebView loads store.epicgames.com/purchase?offers=1-ns-id&... for each
//   offer in turn; an injected script clicks GET -> Place Order -> I Accept,
//   handles EULA, and watches for "Thanks for your order!" per offer.
//   -> fgameClaimResult notification -> evaluateJavaScript in Capacitor view
//   -> window 'fgameClaimResult' event -> claim-bridge.ts
//
// WKWebView cannot run JS inside a cross-origin checkout iframe from the
// page context. We get around that at the native layer: decidePolicyFor
// records the checkout frame's WKFrameInfo, and evaluateJavaScript(_:in:)
// injects the click script straight into that frame. Two injections run:
// a document-end script on the top page (purchase CTA / EULA / success text)
// and, once the checkout frame commits, the same helper injected into that
// frame via `in: frame` so `Place Order` is reachable cross-origin.

/// Injected into the top store page. Polls for the purchase CTA, the EULA
/// checkbox and the success banner, reporting each transition back to native
/// with a `fgame://claim-ev?step=...` navigation that decidePolicy cancels.
private func fgameClaimTopScript() -> String {
    return """
    (function () {
      var ACTIVE = true;
      var clickedCta = false;
      function ev(step) {
        try {
          var q = 'fgame://claim-ev?step=' + encodeURIComponent(step);
          window.location.href = q;
        } catch (e) {}
      }
      function visible(el) {
        if (!el) return false;
        var r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      }
      function clickText(sel, texts) {
        var nodes = document.querySelectorAll(sel);
        for (var i = 0; i < nodes.length; i++) {
          var n = nodes[i], t = (n.innerText || n.textContent || '').trim().toLowerCase();
          if (!t || n.disabled || !visible(n)) continue;
          for (var j = 0; j < texts.length; j++) {
            if (t.indexOf(texts[j]) >= 0) { n.click(); return true; }
          }
        }
        return false;
      }
      // Epic 新版移动结算页把免费 CTA 写成「添加到库」(Add to Library)，
      // 不再是「获取」；取消/关闭/下载/登录类按钮一律不点。
      function findCta() {
        var nodes = document.querySelectorAll('button, [role="button"]');
        var words = ['添加到库', '添加至库', 'add to library', '立即领取', '下订单', '立即下单',
                     '确认订单', 'confirm order', 'place order', 'complete order', 'buy now'];
        for (var i = 0; i < nodes.length; i++) {
          var n = nodes[i], t = (n.innerText || n.textContent || '').trim().toLowerCase();
          if (!t || n.disabled || !visible(n)) continue;
          if (/取消|关闭|返回|下载|登录|注册|加入购物车|愿望|cancel|close|download|sign in|log in|wishlist/.test(t)) continue;
          for (var j = 0; j < words.length; j++) {
            if (t.indexOf(words[j]) >= 0) return n;
          }
        }
        return null;
      }
      function tick() {
        if (!ACTIVE) return;
        try {
          var txt = (document.body && document.body.innerText || '').toLowerCase();
          if (txt.indexOf('thanks for your order') >= 0 || txt.indexOf('thank you for your order') >= 0 ||
              txt.indexOf('added to your library') >= 0 || txt.indexOf('added to library') >= 0 ||
              txt.indexOf('感谢您的订单') >= 0 || txt.indexOf('感谢您的购买') >= 0 ||
              txt.indexOf('已添加到库') >= 0 || txt.indexOf('已添加至库') >= 0) {
            ev('success'); ACTIVE = false; return;
          }
          if (txt.indexOf('already own') >= 0 || txt.indexOf('in library') >= 0 || txt.indexOf('in your library') >= 0 ||
              txt.indexOf('已在您的库中') >= 0 || txt.indexOf('已在库中') >= 0) {
            ev('owned'); ACTIVE = false; return;
          }
          if (txt.indexOf('captcha') >= 0 || txt.indexOf('验证码') >= 0) {
            ev('captcha'); ACTIVE = false; return;
          }
          // "Account id is missing" / "发生意外错误" and every localised
          // checkout error ("在尝试处理您的请求时发生错误…") mean this WebView
          // session can't finish the order. Report needlogin so native opens
          // the official sign-in page here and retries the same offer.
          if (txt.indexOf('account id is missing') >= 0 || txt.indexOf('account id is not') >= 0 ||
              txt.indexOf('发生意外错误') >= 0 || txt.indexOf('an unexpected error') >= 0 ||
              txt.indexOf('unknown error') >= 0 || txt.indexOf('something went wrong') >= 0 ||
              txt.indexOf('an error occurred') >= 0 || txt.indexOf('we couldn\'t') >= 0 ||
              txt.indexOf('未知错误') >= 0 || txt.indexOf('发生错误') >= 0 ||
              txt.indexOf('出现错误') >= 0 || txt.indexOf('出了点问题') >= 0) {
            ev('needlogin'); ACTIVE = false; return;
          }
          // Never AUTO-CLICK on Epic's sign-in/auth pages — they have their own
          // "Continue" buttons and must be driven by the human logging in.
          var path = (window.location.pathname || '').toLowerCase();
          if (path.indexOf('/id/') >= 0 || path.indexOf('login') >= 0) {
            setTimeout(tick, 700); return;
          }
          var agree = document.querySelector('#agree') || document.querySelector('input[type=checkbox][id*=agree]');
          if (agree && !agree.checked && visible(agree)) { agree.click(); }
          var accepted = clickText('button', ['i accept', 'yes, buy now', '我接受', '同意并继续']);
          if (accepted) { ev('accepted'); }
          if (!clickedCta) {
            var target = null;
            var cta = document.querySelector('button[data-testid="purchase-cta-button"]');
            if (cta && visible(cta) && !cta.disabled) {
              var ct = (cta.innerText || '').trim().toLowerCase();
              if (ct.indexOf('in library') >= 0 || ct.indexOf('已在库') >= 0) { ev('owned'); ACTIVE = false; return; }
              if (ct.indexOf('get') >= 0 || ct.indexOf('buy') >= 0 || ct.indexOf('add to library') >= 0 ||
                  ct.indexOf('获取') >= 0 || ct.indexOf('购买') >= 0 || ct.indexOf('领取') >= 0 || ct.indexOf('添加到库') >= 0) {
                target = cta;
              }
            }
            if (!target) target = findCta();
            if (target) {
              clickedCta = true;
              target.click();
              ev('cta');
              setTimeout(function () { clickedCta = false; }, 5000);
            }
          }
        } catch (e) {}
        setTimeout(tick, 700);
      }
      setTimeout(tick, 900);
    })();
    """
}

/// Injected into the checkout frame (via evaluateJavaScript in:frame).
/// Clicks Place Order once the total is 0, handles EU "I Accept" and PIN.
private func fgameClaimFrameScript() -> String {
    return """
    (function () {
      // The injector re-runs this script every second (to survive iframe
      // reloads); only the first run in a given document may start a ticker,
      // otherwise dozens of copies would all click Place Order.
      if (window.__fgameClaimFrame) return;
      window.__fgameClaimFrame = true;
      var ACTIVE = true;
      var clickedOrder = false;
      function ev(step) {
        try { window.location.href = 'fgame://claim-ev?step=' + encodeURIComponent(step); } catch (e) {}
      }
      function visible(el) {
        if (!el) return false;
        var r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      }
      function clickText(texts) {
        var nodes = document.querySelectorAll('button');
        for (var i = 0; i < nodes.length; i++) {
          var n = nodes[i], t = (n.innerText || n.textContent || '').trim().toLowerCase();
          if (!t || t.indexOf('loading') >= 0 || n.disabled) continue;
          for (var j = 0; j < texts.length; j++) {
            if (t.indexOf(texts[j]) >= 0 && visible(n)) { n.click(); return true; }
          }
        }
        return false;
      }
      function tick() {
        if (!ACTIVE) return;
        try {
          var txt = (document.body && document.body.innerText || '').toLowerCase();
          if (txt.indexOf('thanks for your order') >= 0 || txt.indexOf('thank you for your order') >= 0 ||
              txt.indexOf('added to your library') >= 0 || txt.indexOf('added to library') >= 0 ||
              txt.indexOf('感谢您的订单') >= 0 || txt.indexOf('感谢您的购买') >= 0 ||
              txt.indexOf('已添加到库') >= 0 || txt.indexOf('已添加至库') >= 0) {
            ev('success'); ACTIVE = false; return;
          }
          if (txt.indexOf('captcha') >= 0 || txt.indexOf('challenge') >= 0 || txt.indexOf('验证码') >= 0) {
            ev('captcha'); ACTIVE = false; return;
          }
          if (txt.indexOf('account id is missing') >= 0 || txt.indexOf('account id is not') >= 0 ||
              txt.indexOf('发生意外错误') >= 0 || txt.indexOf('an unexpected error') >= 0 ||
              txt.indexOf('unknown error') >= 0 || txt.indexOf('something went wrong') >= 0 ||
              txt.indexOf('an error occurred') >= 0 || txt.indexOf('we couldn\'t') >= 0 ||
              txt.indexOf('未知错误') >= 0 || txt.indexOf('发生错误') >= 0 ||
              txt.indexOf('出现错误') >= 0 || txt.indexOf('出了点问题') >= 0) {
            ev('needlogin'); ACTIVE = false; return;
          }
          if (clickedOrder) { setTimeout(tick, 800); return; }
          var accepted = clickText(['i accept', 'accept', '我接受', '同意并继续']);
          if (accepted) { ev('accepted'); return; }
          var placed = clickText(['place order', 'complete order', 'buy now', 'add to library',
                                  '下订单', '提交订单', '确认订单', '添加到库', '添加至库']);
          if (placed) {
            clickedOrder = true;
            ev('placed');
            setTimeout(function () { clickedOrder = false; }, 5000);
          }
        } catch (e) {}
        setTimeout(tick, 800);
      }
      setTimeout(tick, 900);
    })();
    """
}

struct FGameClaimOffer {
    let namespace: String
    let offerId: String
    let title: String
}

private enum FGameClaimStep {
    case success, owned, needlogin, captcha, error
}

final class FGameClaimViewController: UIViewController, WKNavigationDelegate {
    private let offers: [FGameClaimOffer]
    private var webView: WKWebView!
    private var index = 0
    private var claimed: [String] = []
    // Titles already present in the user's Epic library ("already own" /
    // "in library"). These are NOT new orders but the game IS in the account,
    // so the app must still mark the deal 已领取 — otherwise a game the user
    // already owns stays stuck on 「限免 FREE」 after one-tap claim.
    private var owned: [String] = []
    private var failed: [String] = []
    private var finished = false
    private var checkoutFrame: WKFrameInfo?
    private var frameInjectTimer: Timer?
    /// Per-offer watchdog: if Epic's page never reaches success/owned/error
    /// (e.g. an unrecognised page), advance instead of spinning forever.
    private var offerWatchdog: Timer?
    private var offerGeneration = 0
    /// Epic checkout reported "Account id is missing" — the WKWebView has no
    /// signed-in Epic session. We open the official sign-in page IN THIS web
    /// view (same .default() cookie jar), let the user log in, then retry the
    /// current offer. The index is NOT advanced while waiting for login.
    private var awaitingLogin = false
    /// When the login gate opened — auto-detect only after a few seconds so a
    /// transient redirect during page load can't be mistaken for a login.
    private var loginGateOpenedAt: Date?
    /// Guard against an endless login→purchase→needlogin loop on one offer.
    private var loginRetryIndex = -1
    private var loginRetryCount = 0
    /// Native DOM poll (every 0.7s). Epic's checkout error dialog ("在尝试处理您的
    /// 请求时发生错误…") is rendered by the SPA without any navigation, and the
    /// store's CSP can swallow the injected script's fgame:// event — so native
    /// reads the page text itself instead of relying only on decidePolicy.
    private var pollTimer: Timer?
    private var pollBusy = false
    /// True once the CURRENT offer hit a terminal step (success/owned/error), so
    /// the JS event and the native poll can never advance the queue twice.
    private var offerResolved = false
    /// Debounce so two signals for the same state (JS event + poll) act once.
    private var lastStepAt = Date.distantPast
    /// The offer that failed last — 「用浏览器」 opens this one even after the
    /// queue index has already moved past it.
    private var browserOffer: FGameClaimOffer?

    /// Official Epic sign-in landing page. No redirectUrl: after login Epic
    /// returns to its own site/home, which native detects to auto-resume.
    private let epicSignInURL = "https://www.epicgames.com/id/login/guided?lang=zh-CN"

    init(offers: [FGameClaimOffer]) {
        self.offers = offers
        super.init(nibName: nil, bundle: nil)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 0.043, green: 0.063, blue: 0.149, alpha: 1)

        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        let top = WKUserScript(source: fgameClaimTopScript(), injectionTime: .atDocumentEnd, forMainFrameOnly: true)
        config.userContentController.addUserScript(top)

        webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        webView.translatesAutoresizingMaskIntoConstraints = false
        webView.allowsBackForwardNavigationGestures = true
        // Epic decides whether to serve the web 0-cost checkout or an
        // "install the mobile app" page from the User-Agent. The default
        // WKWebView UA looks like iOS Safari, so store.epicgames.com/purchase
        // redirects mobile giveaways to a "download the app" page instead of
        // the cart. Present as desktop Safari so the real checkout renders here.
        webView.customUserAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15"

        let bar = UIView()
        bar.translatesAutoresizingMaskIntoConstraints = false
        bar.backgroundColor = UIColor(red: 0.043, green: 0.063, blue: 0.149, alpha: 1)
        let title = UILabel()
        title.translatesAutoresizingMaskIntoConstraints = false
        title.text = "一键领取 Epic 游戏"
        title.textColor = .white
        title.font = .boldSystemFont(ofSize: 15)
        title.lineBreakMode = .byTruncatingTail
        let progress = UILabel()
        progress.translatesAutoresizingMaskIntoConstraints = false
        progress.text = "准备中…"
        progress.textColor = UIColor(white: 0.75, alpha: 1)
        progress.font = .systemFont(ofSize: 12)
        progress.lineBreakMode = .byTruncatingTail
        progress.tag = 9101
        // Shown only while waiting for the user to sign in to Epic in this
        // WebView. Tapping it re-loads the current offer now that cookies are
        // present. A fallback in case auto-detect of the login redirect fails.
        let resume = UIButton(type: .system)
        resume.translatesAutoresizingMaskIntoConstraints = false
        resume.setTitle("继续领取", for: .normal)
        resume.setTitleColor(UIColor(red: 0.45, green: 0.85, blue: 1, alpha: 1), for: .normal)
        resume.titleLabel?.font = .systemFont(ofSize: 14, weight: .semibold)
        resume.addTarget(self, action: #selector(resumeAfterLoginTapped), for: .touchUpInside)
        resume.tag = 9102
        resume.isHidden = true
        // Manual fallback: Epic's own checkout sometimes rejects the embedded
        // session ("在尝试处理您的请求时发生错误"). Safari has the user's real
        // Epic login, so let them finish the 0-cost order there.
        let openInBrowser = UIButton(type: .system)
        openInBrowser.translatesAutoresizingMaskIntoConstraints = false
        openInBrowser.setTitle("用浏览器", for: .normal)
        openInBrowser.setTitleColor(UIColor(red: 0.45, green: 0.85, blue: 1, alpha: 1), for: .normal)
        openInBrowser.titleLabel?.font = .systemFont(ofSize: 14, weight: .semibold)
        openInBrowser.addTarget(self, action: #selector(openInBrowserTapped), for: .touchUpInside)
        openInBrowser.tag = 9103
        openInBrowser.isHidden = true
        let close = UIButton(type: .system)
        close.translatesAutoresizingMaskIntoConstraints = false
        close.setTitle("结束", for: .normal)
        close.setTitleColor(.white, for: .normal)
        close.titleLabel?.font = .systemFont(ofSize: 15, weight: .semibold)
        close.addTarget(self, action: #selector(closeTapped), for: .touchUpInside)

        let actions = UIStackView(arrangedSubviews: [resume, openInBrowser, close])
        actions.translatesAutoresizingMaskIntoConstraints = false
        actions.axis = .horizontal
        actions.alignment = .center
        actions.spacing = 14

        view.addSubview(bar)
        bar.addSubview(title)
        bar.addSubview(progress)
        bar.addSubview(actions)
        view.addSubview(webView)

        NSLayoutConstraint.activate([
            bar.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            bar.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            bar.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            bar.heightAnchor.constraint(equalToConstant: 52),
            title.centerYAnchor.constraint(equalTo: bar.centerYAnchor),
            title.leadingAnchor.constraint(equalTo: bar.leadingAnchor, constant: 18),
            title.trailingAnchor.constraint(lessThanOrEqualTo: actions.leadingAnchor, constant: -10),
            progress.topAnchor.constraint(equalTo: title.bottomAnchor, constant: 2),
            progress.leadingAnchor.constraint(equalTo: bar.leadingAnchor, constant: 18),
            progress.trailingAnchor.constraint(lessThanOrEqualTo: actions.leadingAnchor, constant: -10),
            actions.centerYAnchor.constraint(equalTo: bar.centerYAnchor),
            actions.trailingAnchor.constraint(equalTo: bar.trailingAnchor, constant: -16),
            webView.topAnchor.constraint(equalTo: bar.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            webView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])

        frameInjectTimer = Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { [weak self] _ in
            guard let self = self, let frame = self.checkoutFrame else { return }
            self.webView.evaluateJavaScript(fgameClaimFrameScript(), in: frame, in: .page, completionHandler: nil)
        }
        pollTimer = Timer.scheduledTimer(withTimeInterval: 0.7, repeats: true) { [weak self] _ in
            self?.pollPage()
        }
        loadCurrentOffer()
    }

    @objc private func openInBrowserTapped() {
        guard let offer = browserOffer ?? (index < offers.count ? offers[index] : nil) else { return }
        let encoded = "1-\(offer.namespace)-\(offer.offerId)"
            .addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? "1-\(offer.namespace)-\(offer.offerId)"
        if let url = URL(string: "https://store.epicgames.com/purchase?offers=\(encoded)") {
            UIApplication.shared.open(url)
        }
    }

    private func setProgress(_ text: String) {
        if let p = view.viewWithTag(9101) as? UILabel { p.text = text }
    }

    // MARK: - Login gate ("Account id is missing")
    //
    // Epic's 0-cost checkout needs a signed-in Epic account in this exact
    // browser session. If the user only logged in elsewhere (e.g. the detail
    // page's target=_blank link opens Safari with a different cookie jar), the
    // checkout returns "Account id is missing". We handle that step by loading
    // the official sign-in page IN THIS WebView, so the session cookies land
    // where the checkout will later read them, then resume the same offer.

    private func enterLoginGate() {
        guard !awaitingLogin else { return }
        // Cap retries per offer so a persistent server-side error can't loop.
        if loginRetryIndex == index { loginRetryCount += 1 }
        else { loginRetryIndex = index; loginRetryCount = 1 }
        awaitingLogin = true
        loginGateOpenedAt = Date()
        cancelWatchdog()
        checkoutFrame = nil
        setProgress("需要登录 / 重新验证 Epic：请在页面内登录，之后自动继续")
        if let btn = view.viewWithTag(9102) as? UIButton { btn.isHidden = false }
        webView.load(URLRequest(url: URL(string: epicSignInURL)!))
    }

    /// Re-load the current offer after sign-in. The index was NOT advanced on
    /// needlogin, so this retries the same offer with fresh session cookies.
    private func resumeAfterLogin() {
        guard awaitingLogin else { return }
        awaitingLogin = false
        loginGateOpenedAt = nil
        pollBusy = false
        lastStepAt = Date.distantPast
        if let btn = view.viewWithTag(9102) as? UIButton { btn.isHidden = true }
        setProgress("已登录，继续领取…")
        loadCurrentOffer()
    }

    @objc private func resumeAfterLoginTapped() { resumeAfterLogin() }

    /// True when `url` looks like a post-login Epic page (browser session now
    /// has an account). The sign-in page lives under /id/, so reaching any
    /// other epicgames.com page means the user got through. We deliberately
    /// exclude the sign-in URL itself and cross-origin OAuth hops.
    private func isPostLoginPage(_ url: URL) -> Bool {
        guard url.scheme?.lowercased() == "https",
              let host = url.host?.lowercased(),
              host.contains("epicgames.com") else { return false }
        let path = url.path.lowercased()
        if path.hasPrefix("/id/") { return false }
        if path.contains("login") { return false }
        return true
    }

    /// Cancel the watchdog for the current offer. Called on every terminal
    /// step and on finish so a stale timer never advances twice.
    private func cancelWatchdog() {
        offerWatchdog?.invalidate()
        offerWatchdog = nil
        offerGeneration += 1
    }

    private func loadCurrentOffer() {
        cancelWatchdog()
        offerResolved = false
        lastStepAt = Date.distantPast
        guard index < offers.count else { finish(); return }
        let offer = offers[index]
        browserOffer = offer
        let gen = offerGeneration
        setProgress("领取 \(index + 1)/\(offers.count)：\(offer.title)")
        // 25s per offer: enough for a slow 0-order, short enough to unstick.
        offerWatchdog = Timer.scheduledTimer(withTimeInterval: 25, repeats: false) { [weak self] _ in
            guard let self = self, self.offerGeneration == gen, !self.finished else { return }
            self.markFailed("超时，请手动领取")
        }
        let encoded = "1-\(offer.namespace)-\(offer.offerId)"
            .addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? "1-\(offer.namespace)-\(offer.offerId)"
        if let url = URL(string: "https://store.epicgames.com/purchase?offers=\(encoded)") {
            webView.load(URLRequest(url: url))
        } else {
            failed.append(offer.title); index += 1; loadCurrentOffer()
        }
    }

    @objc private func closeTapped() { finish() }

    private func finish() {
        guard !finished else { return }
        finished = true
        cancelWatchdog()
        frameInjectTimer?.invalidate()
        frameInjectTimer = nil
        pollTimer?.invalidate()
        pollTimer = nil
        NotificationCenter.default.post(
            name: .fgameClaimResult, object: nil,
            userInfo: ["ok": !failed.isEmpty || !claimed.isEmpty || !owned.isEmpty,
                       "claimed": claimed, "owned": owned, "failed": failed,
                       "total": offers.count]
        )
        dismiss(animated: true)
    }

    /// Single entry point for every terminal step, shared by the page script's
    /// `fgame://claim-ev` event and the native DOM poll. `offerResolved` keeps
    /// the two paths from advancing the same offer twice; the short debounce
    /// keeps back-to-back duplicate events harmless.
    private func handleStep(_ step: FGameClaimStep) {
        guard !finished, !awaitingLogin, index < offers.count else { return }
        if Date().timeIntervalSince(lastStepAt) < 0.5 { return }
        lastStepAt = Date()
        switch step {
        case .success:
            guard !offerResolved else { return }
            offerResolved = true
            claimed.append(offers[index].title)
            index += 1
            checkoutFrame = nil
            cancelWatchdog()
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) { [weak self] in self?.loadCurrentOffer() }
        case .owned:
            // Already in the user's Epic library — record it as owned so the
            // front end still marks the deal 已领取.
            guard !offerResolved else { return }
            offerResolved = true
            owned.append(offers[index].title)
            index += 1
            checkoutFrame = nil
            cancelWatchdog()
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [weak self] in self?.loadCurrentOffer() }
        case .needlogin:
            if loginRetryCount < 2 {
                // Epic's checkout could not resolve / verify the account. Do
                // NOT count as failure or advance — open the official sign-in
                // page in this WebView, then retry the same offer.
                enterLoginGate()
            } else {
                markFailed("登录后仍无法领取，请手动领取")
            }
        case .captcha:
            markFailed("需要验证码，请手动领取")
        case .error:
            markFailed("Epic 返回错误，请手动领取")
        }
    }

    private func markFailed(_ message: String) {
        guard !finished, index < offers.count else { return }
        browserOffer = offers[index]
        if !offerResolved {
            failed.append(offers[index].title)
            offerResolved = true
        }
        index += 1
        checkoutFrame = nil
        cancelWatchdog()
        setProgress(message)
        // Reveal the Safari fallback so the user can finish this 0-cost order
        // with the real browser session instead of being stuck in the shell.
        if let btn = view.viewWithTag(9103) as? UIButton { btn.isHidden = false }
        lastStepAt = Date()
        if index >= offers.count {
            // Queue ended on a failure: hold this screen for a few seconds so
            // 「用浏览器」 is actually tappable, then close with the result.
            setProgress(message + " · 可点「用浏览器」在 Safari 领取")
            DispatchQueue.main.asyncAfter(deadline: .now() + 15) { [weak self] in self?.finish() }
            return
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [weak self] in self?.loadCurrentOffer() }
    }

    // MARK: - Native DOM poll

    private static let claimPollJS = """
    (function(){
      try {
        var t = (document.body && document.body.innerText || '').replace(/\\s+/g, ' ').toLowerCase();
        if (t.length > 6000) { t = t.slice(0, 3000) + ' ' + t.slice(-3000); }
        return JSON.stringify({ href: String(window.location.href || ''), text: t });
      } catch (e) { return '{}'; }
    })();
    """

    private func pollPage() {
        guard !finished, !awaitingLogin, !pollBusy, index < offers.count else { return }
        pollBusy = true
        webView.evaluateJavaScript(FGameClaimViewController.claimPollJS) { [weak self] value, _ in
            guard let self = self else { return }
            self.pollBusy = false
            self.consumePoll(value)
        }
        if let frame = checkoutFrame {
            webView.evaluateJavaScript(FGameClaimViewController.claimPollJS, in: frame, in: .page) { [weak self] result in
                guard let self = self else { return }
                if case .success(let value) = result {
                    self.consumePoll(value)
                }
            }
        }
    }

    private func consumePoll(_ value: Any?) {
        guard !finished, !awaitingLogin, index < offers.count,
              let s = value as? String, let d = s.data(using: .utf8),
              let obj = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] else { return }
        let href = obj["href"] as? String ?? ""
        let text = obj["text"] as? String ?? ""
        classify(text, href: href)
    }

    /// Classify the visible text. Works on pages whose CSP blocks the
    /// custom-scheme event, and on SPA error dialogs that appear without any
    /// navigation (e.g. Epic's "在尝试处理您的请求时发生错误。请检查您的网络连接…").
    private func classify(_ text: String, href: String) {
        let lower = text.lowercased()
        let path = URL(string: href)?.path.lowercased() ?? ""
        // Sign-in pages are driven by the human — never auto-act there.
        if path.hasPrefix("/id/") || path.contains("login") { return }

        if lower.contains("thanks for your order") || lower.contains("thank you for your order") ||
            lower.contains("added to your library") || lower.contains("added to library") ||
            lower.contains("感谢您的订单") || lower.contains("感谢您的购买") || lower.contains("感谢您购买") ||
            lower.contains("已添加到库") || lower.contains("已添加至库") {
            handleStep(.success)
            return
        }
        if lower.contains("already own") || lower.contains("in your library") || lower.contains("in library") ||
            lower.contains("已在您的库中") || lower.contains("已在库中") || lower.contains("您已拥有") {
            handleStep(.owned)
            return
        }
        if lower.contains("captcha") || lower.contains("验证码") || lower.contains("不是机器人") {
            handleStep(.captcha)
            return
        }
        let failure = lower.contains("account id is missing") || lower.contains("account id is not") ||
            lower.contains("an unexpected error") || lower.contains("发生意外错误") ||
            lower.contains("处理您的请求时发生错误") || lower.contains("发生错误") ||
            lower.contains("出现错误") || lower.contains("未知错误") || lower.contains("出了点问题") ||
            lower.contains("unknown error") || lower.contains("something went wrong") ||
            lower.contains("an error occurred") || lower.contains("we couldn't")
        if failure {
            handleStep(.needlogin)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let url = navigationAction.request.url, url.scheme == "fgame", url.host == "claim-ev" {
            let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
            let step = items.first(where: { $0.name == "step" })?.value ?? ""
            switch step {
            case "success": handleStep(.success)
            case "owned": handleStep(.owned)
            case "needlogin": handleStep(.needlogin)
            case "captcha": handleStep(.captcha)
            case "error": handleStep(.error)
            default: break
            }
            decisionHandler(.cancel)
            return
        }
        // While waiting for the user to sign in, watch for navigation to a
        // normal Epic page (login completed → redirected off /id/*). Resume
        // the claim automatically; the 继续领取 button is the manual fallback.
        if awaitingLogin,
           let opened = loginGateOpenedAt,
           Date().timeIntervalSince(opened) > 3.0,
           navigationAction.targetFrame?.isMainFrame == true,
           let url = navigationAction.request.url,
           isPostLoginPage(url) {
            loginGateOpenedAt = nil   // fire the auto-resume only once
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { [weak self] in
                self?.resumeAfterLogin()
            }
        }
        if let f = navigationAction.targetFrame, !f.isMainFrame,
           let u = navigationAction.request.url,
           u.absoluteString.contains("epicgames") {
            checkoutFrame = f
        }
        decisionHandler(.allow)
    }

    /// Read the page as soon as it lands (same classifier as the poll), and
    /// resume right after login even when the guided login page redirects so
    /// fast that the 3s guard in decidePolicy never saw a post-login URL.
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard !finished else { return }
        if awaitingLogin {
            if let url = webView.url, isPostLoginPage(url) {
                loginGateOpenedAt = nil
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [weak self] in
                    self?.resumeAfterLogin()
                }
            }
            return
        }
        pollPage()
    }
}

// MARK: - Page base colour bridge
//
// The Capacitor web view is inset by the safe area, so the strip above the
// status bar and the strip below the home indicator are painted by the
// native window — they showed as pure white under the cream page. The page
// posts its own base colour (--bg) here and we repaint the window / web view
// with it, so both themes stay seamless. Web builds never call this.

final class FGameThemeHandler: NSObject, WKScriptMessageHandler {
    var onColor: ((UIColor) -> Void)?

    func userContentController(
        _ userContentController: WKUserContentController,
        didReceive message: WKScriptMessage
    ) {
        guard message.name == "fgameTheme",
              let hex = message.body as? String,
              let color = UIColor(fgameHex: hex) else { return }
        onColor?(color)
    }
}

extension UIColor {
    /// "#fbf4e9" / "fbf4e9" -> colour. Returns nil for anything else.
    convenience init?(fgameHex: String) {
        var s = fgameHex.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        if s.hasPrefix("#") { s.removeFirst() }
        guard s.count == 6, let v = UInt32(s, radix: 16) else { return nil }
        self.init(
            red: CGFloat((v >> 16) & 0xFF) / 255.0,
            green: CGFloat((v >> 8) & 0xFF) / 255.0,
            blue: CGFloat(v & 0xFF) / 255.0,
            alpha: 1.0
        )
    }
}

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?
    private var themeHandler: FGameThemeHandler?
    private var themePoll: Timer?
    /// 贴在 WebView 后面的一块底色，盖住底部安全区。iOS 用 safe area 给
    /// WebView 做 contentInset，最底部那一条属于原生窗口：页面滚到底再
    /// 回弹时会把这条黑边拉出来（窗口默认色是黑）。这块 view 用页面底色
    /// 画在最底层，回弹时露出来的就是页面底色而不是黑边。
    private var bottomScrim: UIView?

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool {
        NotificationCenter.default.addObserver(
            forName: .fgameOAuthCode,
            object: nil,
            queue: .main
        ) { [weak self] note in
            guard let self = self else { return }
            let platform = note.userInfo?["platform"] as? String ?? "epic"
            let code = note.userInfo?["code"] as? String ?? ""
            guard !code.isEmpty else { return }
            let obj: [String: String] = ["platform": platform, "code": code]
            guard let data = try? JSONSerialization.data(withJSONObject: obj),
                  let b64 = data.base64EncodedString() as String? else { return }
            let js = "(function(){try{var d=JSON.parse(atob('\(b64)'));" +
                     "window.dispatchEvent(new CustomEvent('fgameOAuthCode',{detail:d}));}catch(e){}})();"
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                guard let root = self.window?.rootViewController?.view,
                      let web = fgameFindWebView(root) else { return }
                web.evaluateJavaScript(js, completionHandler: nil)
            }
        }
        // Forward one-tap claim results back to the page.
        NotificationCenter.default.addObserver(
            forName: .fgameClaimResult,
            object: nil,
            queue: .main
        ) { [weak self] note in
            guard let self = self else { return }
            let obj: [String: Any] = [
                "ok": note.userInfo?["ok"] as? Bool ?? false,
                "claimed": note.userInfo?["claimed"] as? [String] ?? [],
                "owned": note.userInfo?["owned"] as? [String] ?? [],
                "failed": note.userInfo?["failed"] as? [String] ?? [],
                "total": note.userInfo?["total"] as? Int ?? 0,
            ]
            guard let data = try? JSONSerialization.data(withJSONObject: obj),
                  let b64 = data.base64EncodedString() as String? else { return }
            let js = "(function(){try{var d=JSON.parse(atob('\(b64)'));" +
                     "window.dispatchEvent(new CustomEvent('fgameClaimResult',{detail:d}));}catch(e){}})();"
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                guard let root = self.window?.rootViewController?.view,
                      let web = fgameFindWebView(root) else { return }
                web.evaluateJavaScript(js, completionHandler: nil)
            }
        }
        return true
    }

    /// Registers the page-colour bridge on the Capacitor web view. Called on
    /// becoming active (the web view exists by then) with a few delayed
    /// retries, since the bridge must be in place before the page's first
    /// theme post.
    private func installThemeBridge() {
        guard let root = window?.rootViewController?.view,
              let web = fgameFindWebView(root) else { return }
        if themeHandler == nil {
            let handler = FGameThemeHandler()
            handler.onColor = { [weak self] color in
                guard let self = self,
                      let root = self.window?.rootViewController?.view,
                      let live = fgameFindWebView(root) else { return }
                self.paint(color, in: live)
            }
            web.configuration.userContentController.add(handler, name: "fgameTheme")
            web.isOpaque = false
            web.backgroundColor = .clear
            web.scrollView.backgroundColor = .clear
            // 关掉橡皮筋回弹：滚到列表尽头再上拉会把整页顶起来，露出
            // WebView 之外的窗口底色（黑边）。下拉刷新是自己用 touch
            // 事件实现的，不依赖系统 bounce。
            web.scrollView.bounces = false
            web.scrollView.alwaysBounceVertical = false
            web.scrollView.alwaysBounceHorizontal = false
            installBottomScrim(in: root)
            themeHandler = handler
        }
        startThemePoll()
    }

    private func paint(_ color: UIColor, in web: WKWebView) {
        window?.backgroundColor = color
        window?.rootViewController?.view.backgroundColor = color
        web.backgroundColor = .clear
        web.scrollView.backgroundColor = .clear
        bottomScrim?.backgroundColor = color
    }

    /// 一块铺满窗口底部 140pt 的底色层，插在 WebView 之下。
    private func installBottomScrim(in root: UIView) {
        if let scrim = bottomScrim, scrim.superview != nil {
            scrim.backgroundColor = window?.backgroundColor
            return
        }
        let scrim = UIView(frame: CGRect(x: 0, y: root.bounds.height - 140, width: root.bounds.width, height: 140))
        scrim.autoresizingMask = [.flexibleWidth, .flexibleTopMargin]
        scrim.isUserInteractionEnabled = false
        scrim.backgroundColor = window?.backgroundColor
        root.insertSubview(scrim, at: 0)
        bottomScrim = scrim
    }

    /// Every 1.5s, read the page's own --bg and match the window to it. This
    /// is the reliable path: a message handler added after the web view was
    /// created is not guaranteed to be registered, so the poll guarantees the
    /// strips around the inset web view follow the page in both themes.
    private func startThemePoll() {
        guard themePoll == nil else { return }
        syncWindowColor()
        themePoll = Timer.scheduledTimer(withTimeInterval: 1.5, repeats: true) { [weak self] _ in
            self?.syncWindowColor()
        }
    }

    private func syncWindowColor() {
        guard let root = window?.rootViewController?.view,
              let web = fgameFindWebView(root) else { return }
        web.evaluateJavaScript("getComputedStyle(document.documentElement).getPropertyValue('--bg')") { [weak self] value, _ in
            guard let self = self,
                  let hex = value as? String,
                  let color = UIColor(fgameHex: hex) else { return }
            DispatchQueue.main.async { self.paint(color, in: web) }
        }
    }

    func applicationDidBecomeActive(_ application: UIApplication) {
        installThemeBridge()
        for delay in [0.4, 1.2, 2.5] {
            DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                self?.installThemeBridge()
            }
        }
    }

    func application(_ app: UIApplication, open url: URL,
                     options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
        // fgame://oauth?platform=epic&url=<percent-encoded official login URL>
        if url.scheme == "fgame", url.host == "oauth" {
            let comps = URLComponents(url: url, resolvingAgainstBaseURL: false)
            let items = comps?.queryItems ?? []
            let platform = items.first(where: { $0.name == "platform" })?.value ?? "epic"
            let target = items.first(where: { $0.name == "url" })?.value ?? ""
            if let targetURL = URL(string: target),
               ["https"].contains(targetURL.scheme?.lowercased() ?? "") {
                DispatchQueue.main.async {
                    let vc = FGAMEOAuthViewController(platform: platform, url: targetURL)
                    vc.modalPresentationStyle = .fullScreen
                    self.window?.rootViewController?.present(vc, animated: true)
                }
            }
            return true
        }
        // fgame://claim?payload=<base64 JSON of {offers:[{namespace,offerId,title}]}>
        if url.scheme == "fgame", url.host == "claim" {
            let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
            let payload = items.first(where: { $0.name == "payload" })?.value ?? ""
            var offers: [FGameClaimOffer] = []
            if let raw = payload.data(using: .utf8),
               let decoded = Data(base64Encoded: raw),
               let json = (try? JSONSerialization.jsonObject(with: decoded)) as? [String: Any],
               let arr = json["offers"] as? [[String: Any]] {
                for o in arr {
                    let ns = o["namespace"] as? String ?? ""
                    let oid = o["offerId"] as? String ?? ""
                    let t = o["title"] as? String ?? "游戏"
                    if !ns.isEmpty && !oid.isEmpty {
                        offers.append(FGameClaimOffer(namespace: ns, offerId: oid, title: t))
                    }
                }
            }
            if offers.isEmpty {
                NotificationCenter.default.post(
                    name: .fgameClaimResult, object: nil,
                    userInfo: ["ok": false, "claimed": [], "failed": [], "total": 0]
                )
            } else {
                DispatchQueue.main.async {
                    let vc = FGameClaimViewController(offers: offers)
                    vc.modalPresentationStyle = .fullScreen
                    self.window?.rootViewController?.present(vc, animated: true)
                }
            }
            return true
        }
        return ApplicationDelegateProxy.shared.application(app, open: url, options: options)
    }

    func applicationWillResignActive(_ application: UIApplication) {}
    func applicationDidEnterBackground(_ application: UIApplication) {}
    func applicationWillEnterForeground(_ application: UIApplication) {}
    func applicationWillTerminate(_ application: UIApplication) {}

    func application(_ application: UIApplication,
                     continue userActivity: NSUserActivity,
                     restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void) -> Bool {
        return ApplicationDelegateProxy.shared.application(
            application, continue: userActivity, restorationHandler: restorationHandler
        )
    }
}
