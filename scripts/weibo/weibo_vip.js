/* __SURGE_FAILOPEN_GUARD__ */
(() => {
  if (typeof $response === "undefined" || !$response || typeof $response.body !== "string") {
    if (typeof $done === "function") $done({});
    return;
  }
  const __s = typeof $response.status === "number" ? $response.status : (typeof $response.statusCode === "number" ? $response.statusCode : 200);
  if (__s < 200 || __s >= 300) {
    if (typeof $done === "function") $done({});
    return;
  }
  const __b = $response.body;
  let __c = -1;
  for (let __i = 0; __i < __b.length; __i++) {
    const __ch = __b.charCodeAt(__i);
    if (__ch !== 32 && __ch !== 9 && __ch !== 10 && __ch !== 13 && __ch !== 0xfeff) { __c = __ch; break; }
  }
  if (__c !== 123 && __c !== 91) {
    if (typeof $done === "function") $done({});
    return;
  }
  try {
/**
 * @author fmz200
 * @function 解锁微博会员图标
 * @date 2024-06-13 09:20:00
 * 
 * [MITM]
 * hostname = new.vip.weibo.cn
 * 
 * [rewrite_local]
 * ^https?://new\.vip\.weibo\.cn/aj/appicon/list url script-response-body https://github.com/fmz200/wool_scripts/raw/main/Scripts/weibo/weibo_vip.js
 */

let body = $response.body;
let obj = JSON.parse(body);

if (obj.data?.list) {
  obj.data.list.forEach(function (item) {
    item.cardType = "2";
    item.tag = "";
  });
}

$done({body: JSON.stringify(obj)});

  } catch (_) {
    if (typeof $done === "function") $done({});
  }
})();
