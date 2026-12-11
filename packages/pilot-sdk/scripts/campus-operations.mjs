// These adapters run inside OneTHU SDK's authenticated operation registry.
export const CAMPUS_OPERATIONS = String.raw`
  const read = (name: string, permission: string, items: Record<string, unknown>[], run: ServiceOperation['run']) => {
    operations.push({
      name, description: name, permission, authenticated: true, mutation: false,
      parameters: { type: 'array', items, minItems: items.length, maxItems: items.length, additionalItems: false }, run,
    });
  };
  const id = { type: 'string', minLength: 1, maxLength: 128 };

  read('venue.facets', 'venue:read', [id], withVenue(async ([sceneUuid]) => {
    const [buildings, kinds, sameLevel] = await Promise.all([
      venue.chooseBuildings(sceneUuid),
      venue.devKinds(sceneUuid).catch(error => {
        if (error?.name === 'VenueAuthRequiredError') throw error;
        return [];
      }),
      venue.sameLevel(sceneUuid).catch(error => {
        if (error?.name === 'VenueAuthRequiredError') throw error;
        return null;
      }),
    ]);
    const mask = sameLevel?.siteSceneList?.find(scene => scene.uuid === sceneUuid)?.sceneUseType ?? 0;
    const types = [[1, 'NORMAL'], [2, 'SPORT_GROUP'], [4, 'SPORT_PERSON']] as const;
    const uses = mask > 0 ? types.filter(([flag]) => (mask & flag) !== 0).map(([, type]) => type) : [];
    return { buildings, kinds, uses };
  }));
  read('venue.rooms', 'venue:read', [id, id], withVenue(([building, scene]) => venue.chooseRooms(building, scene)));

  read('services.catalog', 'info:read', [], () => helper.getThosServices());
  read('services.counts', 'info:read', [], () => helper.prepareThosSession());
  read('services.tasks', 'info:read', [{ enum: ['active', 'todo', 'completed', 'drafts', 'unread', 'phases'] }],
    ([kind]) => helper.getThosTasks(kind));
`;

export const VENUE_SSO = String.raw`
    const sportsHome = 'https://www.sports.tsinghua.edu.cn/venue/index.html';
    const identityHost = 'id.tsinghua.edu.cn';
    const sportsHost = 'www.sports.tsinghua.edu.cn';
    const route = (raw: string, base: string) => {
      const url = new URL(raw.replaceAll('&amp;', '&'), base);
      if (url.protocol !== 'https:' || url.username || url.password || url.port ||
          ![identityHost, sportsHost, 'oauth.tsinghua.edu.cn', 'webvpn.tsinghua.edu.cn'].includes(url.hostname)) {
        throw new Error('VENUE_AUTH_REQUIRED');
      }
      return url;
    };
    const follow = async (target: string) => {
      let url = route(target, sportsHome);
      for (let step = 0; step < 6; step++) {
        runtime.assertCurrent(epoch);
        const response = await runtime.http.request(url.href, { redirect: 'follow', direct: true });
        const final = route(response.headers.get('x-onethu-final-url') || response.url || url.href, url.href);
        const html = await response.text();
        runtime.assertCurrent(epoch);
        const raw = /[?&]uniToken=([^&\s"'<>]+)/.exec(final.href)?.[1] ??
          /[?&]uniToken=([^&\s"'<>]+)/.exec(html)?.[1];
        if (raw && final.hostname === sportsHost) return { ticket: decodeURIComponent(raw), final, html };
        if (final.hostname === identityHost && /sm2publicKey|name=["']i_pass["']|login\/checkSingle|id=["']logined/.test(html)) {
          return { ticket: '', final, html };
        }
        const anchor = final.hostname === identityHost ? /<a[^>]+href=["']([^"']*ticket=[^"']*)/i.exec(html)?.[1] : undefined;
        const redirect = anchor ?? /http-equiv=["']?refresh["']?[^>]*url=([^"'>]+)/i.exec(html)?.[1] ??
          /(?:window\.)?location(?:\.href)?\s*=\s*["']([^"']+)["']/i.exec(html)?.[1];
        if (!redirect) return { ticket: '', final, html };
        url = route(redirect, final.href);
      }
      throw new Error('VENUE_AUTH_REQUIRED');
    };
    const cas = await venue.casAddress(sportsHome);
    const landing = await follow(cas);
    let ticket = landing.ticket;
    if (!ticket && landing.final.hostname === identityHost) {
      const consumeDirect = async (callback: string) => {
        ticket = (await follow(route(callback, landing.final.href).href)).ticket;
        return Boolean(ticket);
      };
      if (/login\/checkSingle|id=["']logined/.test(landing.html)) {
        await info.confirmIdCheckSingle(landing.final.href, { consumeDirect });
      } else if (/sm2publicKey|name=["']i_pass["']/.test(landing.html) && info.hasIdCredentials()) {
        await info.ensureDirectIdLogin(landing.final.href, { consumeDirect });
      }
    }
    if (!ticket) throw new Error('VENUE_AUTH_REQUIRED');
    await venue.exchangeUniToken(ticket);
    runtime.assertCurrent(epoch);
    venueEpoch = epoch;
`;
