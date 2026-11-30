function assetUrl(value, base, label) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`缺少${label}。`);
  const url = new URL(value, base);
  if (url.origin !== location.origin || !['http:', 'https:'].includes(url.protocol)) {
    throw new Error(`${label}需要使用本站的文件地址。`);
  }
  return url.href;
}

export async function loadShowroom() {
  const requested = new URL(location.href).searchParams.get('showroom') ?? './showroom.json';
  const url = assetUrl(requested, document.baseURI, '商品目录');
  const response = await fetch(url, { cache: 'no-store', mode: 'same-origin' });
  if (!response.ok) throw new Error(`无法读取商品目录（HTTP ${response.status}）。`);
  const data = await response.json();
  if (!Array.isArray(data.looks) || data.looks.length === 0) throw new Error('请至少添加一套服装。');
  const ids = new Set();
  const looks = data.looks.map((look, index) => {
    if (!look || ![look.id, look.name, look.film].every(s => typeof s === 'string' && s.trim())) {
      throw new Error(`第 ${index + 1} 套的编号、名称或走台素材未填写。`);
    }
    if (ids.has(look.id)) throw new Error(`商品编号重复（${look.id}）。`);
    ids.add(look.id);
    if (look.fogHex != null && !/^#[a-f\d]{6}$/i.test(look.fogHex)) {
      throw new Error(`“${look.name}”的环境色需要使用六位十六进制颜色。`);
    }
    return {
      id: look.id, name: look.name, film: look.film,
      piece: assetUrl(look.piece, url, `“${look.name}”的商品图`),
      fogHex: look.fogHex ?? '#DDD6CA',
    };
  });
  return {
    poster: assetUrl(data.poster, url, '模特首帧'),
    stride: assetUrl(data.stride, url, '走台视频目录'),
    looks,
  };
}

export function showLoadError(error) {
  document.body.classList.remove('is-loading', 'is-ready');
  document.body.classList.add('has-showroom-error');
  const notice = document.getElementById('showroomError');
  notice.textContent = '秀场未能加载。' + error.message;
  notice.hidden = false;
}
