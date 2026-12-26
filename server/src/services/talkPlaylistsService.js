const { Op, col, cast, where: sqlWhere } = require('sequelize');
const { sequelize, models } = require('../db');
const talksService = require('./talksService');
const { NotFoundError, ValidationError, ConflictError, AuthorizationError } = require('../utils/errors/errorTypes');
const { MAX_VIDEOS, extractPlaylistId, fetchPlaylist } = require('../utils/youtubePlaylist');
const { extractYoutubeId, getYoutubeThumbnail } = require('../utils/videoMetadata');
const safestream = require('../utils/safestream');
const { isProgrammeClan } = require('../config/clanKinds');
const logger = require('../utils/logger');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const likeEscape = (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
const personName = (u) => (u ? `${u.firstName || ''} ${u.lastName || ''}`.trim() || null : null);

/**
 * Series of talks from the Talks library, in a set order.
 *
 * Who may do what follows the library: everyone reads, mentors and admins add,
 * and only the person who made a playlist (or an admin) changes it. A playlist
 * holds no videos of its own, so a talk is added to the library once however
 * many series it is in.
 */
class TalkPlaylistsService {
  get _includes() {
    return [
      { model: models.TalkCategory, as: 'category', attributes: ['id', 'name'], required: false },
      { model: models.User, as: 'creator', attributes: ['id', 'firstName', 'lastName'], required: false },
    ];
  }

  async _items(playlistIds, { transaction } = {}) {
    if (!playlistIds.length) return [];
    const items = await models.TalkPlaylistItem.findAll({
      where: { playlistId: { [Op.in]: playlistIds } },
      include: [{ model: models.Talk, as: 'talk', required: true }],
      order: [['playlistId', 'ASC'], ['position', 'ASC'], ['talkId', 'ASC']],
      transaction,
    });
    return items;
  }

  /** The talks this person has finished, from any task that gave them one. */
  async _watched(userId) {
    const rows = await models.AssignedTask.findAll({
      where: { menteeId: userId, status: 'completed', talkIds: { [Op.ne]: null } },
      attributes: ['talkIds'],
      raw: true,
    });
    return new Set(rows.flatMap((r) => r.talkIds || []));
  }

  _shape(playlist, items, user, isAdmin, watched) {
    const talks = items.map((i) => i.talk);
    return {
      id: playlist.id,
      title: playlist.title,
      description: playlist.description,
      category: playlist.category ? { id: playlist.category.id, name: playlist.category.name } : null,
      sourceUrl: playlist.sourceUrl,
      thumbnailUrl: talks.find((t) => t.thumbnailUrl)?.thumbnailUrl || null,
      talkCount: talks.length,
      totalMins: talks.reduce((sum, t) => sum + (t.durationMins || 0), 0),
      watchedCount: talks.filter((t) => watched.has(t.id)).length,
      creatorName: personName(playlist.creator),
      canManage: Boolean(user && (isAdmin || playlist.createdBy === user.id)),
      createdAt: playlist.createdAt,
    };
  }

  async list({ search, categoryId } = {}, user) {
    const where = {};
    const term = String(search || '').trim();
    if (term) {
      const like = `%${likeEscape(term)}%`;
      where[Op.or] = [{ title: { [Op.iLike]: like } }, { description: { [Op.iLike]: like } }];
    }
    if (categoryId) {
      if (!UUID_RE.test(String(categoryId))) throw new ValidationError('Invalid category');
      where.categoryId = categoryId;
    }
    const playlists = await models.TalkPlaylist.findAll({
      where, include: this._includes, order: [['title', 'ASC'], ['id', 'ASC']],
    });
    const [items, isAdmin, watched] = await Promise.all([
      this._items(playlists.map((p) => p.id)), talksService._isAdmin(user), this._watched(user.id),
    ]);
    const byPlaylist = new Map(playlists.map((p) => [p.id, []]));
    for (const item of items) byPlaylist.get(item.playlistId)?.push(item);
    return playlists.map((p) => this._shape(p, byPlaylist.get(p.id), user, isAdmin, watched));
  }

  async _find(id) {
    if (!UUID_RE.test(String(id))) throw new NotFoundError('Playlist not found');
    const playlist = await models.TalkPlaylist.findByPk(id, { include: this._includes });
    if (!playlist) throw new NotFoundError('Playlist not found');
    return playlist;
  }

  async get(id, user) {
    const playlist = await this._find(id);
    const [items, isAdmin, watched] = await Promise.all([
      this._items([playlist.id]), talksService._isAdmin(user), this._watched(user.id),
    ]);
    return {
      ...this._shape(playlist, items, user, isAdmin, watched),
      talks: items.map((i) => ({
        ...talksService._shape(i.talk, user, isAdmin),
        watched: watched.has(i.talkId),
      })),
    };
  }

  async _manageable(id, user) {
    const playlist = await this._find(id);
    if (playlist.createdBy !== user.id && !(await talksService._isAdmin(user))) {
      throw new AuthorizationError('Only the person who made this playlist or an admin can change it');
    }
    return playlist;
  }

  async _fields(data, { partial = false } = {}) {
    const out = {};
    if (!partial || data.title !== undefined) {
      const title = String(data.title || '').trim();
      if (!title) throw new ValidationError('Give the playlist a name');
      if (title.length > 255) throw new ValidationError('The name is too long');
      out.title = title;
    }
    if (data.description !== undefined) out.description = String(data.description || '').trim().slice(0, 5000) || null;
    if (!partial || data.categoryId !== undefined) {
      const id = String(data.categoryId || '');
      const category = UUID_RE.test(id) && await models.TalkCategory.findByPk(id, { attributes: ['id'] });
      if (!category) throw new ValidationError('Pick a topic for this playlist');
      out.categoryId = category.id;
    }
    return out;
  }

  async _talkIds(ids) {
    const unique = [...new Set((Array.isArray(ids) ? ids : []).map(String))];
    if (unique.length > MAX_VIDEOS) throw new ValidationError(`A playlist can hold up to ${MAX_VIDEOS} talks`);
    if (unique.some((id) => !UUID_RE.test(id))) throw new ValidationError('One or more talks do not exist');
    if (unique.length && await models.Talk.count({ where: { id: { [Op.in]: unique } } }) !== unique.length) {
      throw new ValidationError('One or more talks do not exist');
    }
    return unique;
  }

  async _writeItems(playlistId, talkIds, transaction) {
    await models.TalkPlaylistItem.destroy({ where: { playlistId }, transaction });
    if (talkIds.length) {
      await models.TalkPlaylistItem.bulkCreate(
        talkIds.map((talkId, position) => ({ playlistId, talkId, position })), { transaction },
      );
    }
  }

  async create(data, user) {
    const fields = await this._fields(data);
    const talkIds = await this._talkIds(data.talkIds);
    const id = await sequelize.transaction(async (transaction) => {
      const playlist = await models.TalkPlaylist.create({ ...fields, createdBy: user.id }, { transaction });
      await this._writeItems(playlist.id, talkIds, transaction);
      return playlist.id;
    });
    return this.get(id, user);
  }

  /** `talkIds`, when sent, is the whole series in its new order. */
  async update(id, data, user) {
    const playlist = await this._manageable(id, user);
    const fields = await this._fields(data, { partial: true });
    const talkIds = data.talkIds !== undefined ? await this._talkIds(data.talkIds) : null;
    await sequelize.transaction(async (transaction) => {
      await playlist.update(fields, { transaction });
      if (talkIds) await this._writeItems(playlist.id, talkIds, transaction);
    });
    return this.get(id, user);
  }

  /** Save one talk to the end of a playlist. Already in it: nothing changes. */
  async addTalk(id, talkId, user) {
    const playlist = await this._manageable(id, user);
    const [valid] = await this._talkIds([talkId]);
    await sequelize.transaction(async (transaction) => {
      await models.TalkPlaylist.findByPk(playlist.id, { transaction, lock: transaction.LOCK.UPDATE });
      const current = await models.TalkPlaylistItem.findAll({ where: { playlistId: playlist.id }, transaction });
      if (current.some((i) => i.talkId === valid)) return;
      if (current.length >= MAX_VIDEOS) throw new ValidationError(`A playlist can hold up to ${MAX_VIDEOS} talks`);
      await models.TalkPlaylistItem.create({
        playlistId: playlist.id, talkId: valid, position: Math.max(-1, ...current.map((i) => i.position)) + 1,
      }, { transaction });
    });
    return this.get(id, user);
  }

  async remove(id, user) {
    const playlist = await this._manageable(id, user);
    const schedules = await models.MenteeSchedule.findAll({
      where: sqlWhere(cast(col('schedule'), 'text'), { [Op.like]: `%${playlist.id}%` }),
      attributes: ['menteeId', 'clanId'],
    });
    // Only meals still running: a schedule outlives a mentee leaving the clan,
    // and nobody can change one in a frozen clan to let go of the playlist.
    const members = schedules.length ? await models.ClanMembership.findAll({
      where: { userId: { [Op.in]: schedules.map((s) => s.menteeId) }, role: 'mentee', status: { [Op.in]: ['active', 'paused'] } },
      include: [{ model: models.Clan, as: 'clan', attributes: ['id', 'kind', 'frozenAt'], required: true }],
    }) : [];
    const running = new Set(members
      .filter((m) => !(isProgrammeClan(m.clan) && m.clan.frozenAt))
      .map((m) => `${m.userId}|${m.clanId}`));
    const mentees = new Set(schedules.filter((s) => running.has(`${s.menteeId}|${s.clanId}`)).map((s) => s.menteeId)).size;
    if (mentees) {
      throw new ConflictError(`${mentees} mentee${mentees === 1 ? ' gets' : 's get'} talks from this playlist with their meals. Stop that in Schedules first`);
    }
    await playlist.destroy();
    return { removed: true };
  }

  // ── From SafeStream or YouTube ────────────────────────────────────────────

  /** Series on SafeStream, each with the playlist already made from it. */
  async searchSafestream(search) {
    const series = await safestream.searchSeries(search);
    const existing = await models.TalkPlaylist.findAll({
      where: { sourceKey: { [Op.in]: series.map((s) => s.key) } }, attributes: ['id', 'title', 'sourceKey'],
    });
    const byKey = new Map(existing.map((p) => [p.sourceKey, { id: p.id, title: p.title }]));
    return series.map(({ key, ...s }) => ({ ...s, existingPlaylist: byKey.get(key) || null }));
  }

  /** The series or playlist a link points at: its name, its videos in order, and its key. */
  async _read(rawUrl) {
    const seriesId = safestream.extractSeriesId(rawUrl);
    if (seriesId) {
      const { videos, ...source } = await safestream.fetchSeries(seriesId);
      if (!videos.length) throw new ValidationError('That series has no videos on SafeStream right now');
      return { ...source, videos: videos.slice(0, MAX_VIDEOS), truncated: videos.length > MAX_VIDEOS };
    }
    const source = await this._readYoutube(rawUrl);
    return {
      ...source,
      key: source.id,
      url: `https://www.youtube.com/playlist?list=${source.id}`,
      videos: source.videos.map((v) => ({
        ...v,
        key: `youtube:${v.videoId}`,
        url: `https://www.youtube.com/watch?v=${v.videoId}`,
        thumbnailUrl: getYoutubeThumbnail(v.videoId),
      })),
    };
  }

  async _readYoutube(rawUrl) {
    const key = extractPlaylistId(rawUrl);
    if (!key) throw new ValidationError('Paste the link of a SafeStream series or a YouTube playlist');
    let source = null;
    try {
      source = await fetchPlaylist(key);
    } catch (error) {
      logger.warn(`[playlists] YouTube playlist could not be read: ${error.message}`);
    }
    if (!source) {
      throw new ValidationError('YouTube did not show us that playlist. Check that it is public or unlisted, then try again');
    }
    return source;
  }

  /** What a playlist link would bring in, before anything is saved. */
  async preview(rawUrl) {
    const source = await this._read(rawUrl);
    const existing = await models.TalkPlaylist.findOne({ where: { sourceKey: source.key }, attributes: ['id', 'title'] });
    return {
      title: source.title,
      description: source.description,
      channel: source.channel,
      talkCount: source.videos.length,
      truncated: source.truncated,
      totalMins: source.videos.reduce((sum, v) => sum + (v.durationMins || 0), 0),
      talks: source.videos.slice(0, 5).map((v) => ({
        title: v.title, durationMins: v.durationMins, thumbnailUrl: v.thumbnailUrl,
      })),
      existingPlaylist: existing ? { id: existing.id, title: existing.title } : null,
    };
  }

  /** Library talks for these videos, in order, adding the ones not there yet. */
  async _talksForVideos(videos, categoryId, user, transaction) {
    const known = new Map();
    const library = await models.Talk.findAll({
      where: { [Op.or]: [{ urlKey: { [Op.in]: videos.map((v) => v.key) } }, { url: { [Op.iLike]: '%youtu%' } }] },
      attributes: ['id', 'url', 'urlKey'],
      transaction,
    });
    for (const talk of library) {
      // A YouTube talk from before links were keyed by video id has its link as its key.
      const videoId = extractYoutubeId(talk.url);
      for (const key of [talk.urlKey, videoId && `youtube:${videoId}`]) {
        if (key && !known.has(key)) known.set(key, talk.id);
      }
    }
    const missing = videos.filter((v) => !known.has(v.key));
    if (missing.length) {
      const created = await models.Talk.bulkCreate(missing.map((v) => ({
        title: v.title.slice(0, 255),
        speaker: v.channel ? v.channel.slice(0, 150) : null,
        url: v.url,
        urlKey: v.key,
        thumbnailUrl: v.thumbnailUrl,
        durationMins: v.durationMins,
        uploadedBy: user.id,
      })), { transaction });
      await models.TalkCategoryLink.bulkCreate(created.map((t) => ({ talkId: t.id, categoryId })), { transaction });
      created.forEach((talk, i) => known.set(missing[i].key, talk.id));
    }
    return { talkIds: videos.map((v) => known.get(v.key)), added: missing.length };
  }

  async importPlaylist(data, user) {
    const source = await this._read(data.url);
    const fields = await this._fields({
      title: data.title || source.title,
      description: data.description !== undefined ? data.description : source.description,
      categoryId: data.categoryId,
    });
    const existing = await models.TalkPlaylist.findOne({ where: { sourceKey: source.key }, attributes: ['title'] });
    if (existing) throw new ConflictError(`That playlist is already here as "${existing.title}"`);
    let id;
    try {
      id = await sequelize.transaction(async (transaction) => {
        const { talkIds } = await this._talksForVideos(source.videos, fields.categoryId, user, transaction);
        const playlist = await models.TalkPlaylist.create({
          ...fields,
          sourceUrl: source.url,
          sourceKey: source.key,
          createdBy: user.id,
        }, { transaction });
        await this._writeItems(playlist.id, [...new Set(talkIds)], transaction);
        return playlist.id;
      });
    } catch (error) {
      if (error.name === 'SequelizeUniqueConstraintError') {
        throw new ConflictError('Somebody is adding the same videos right now. Try again in a moment');
      }
      throw error;
    }
    return this.get(id, user);
  }

  /**
   * Bring in what the source has added since. New videos go on the end; nothing is
   * removed or moved, because the order here may have been changed on purpose.
   */
  async sync(id, user) {
    const playlist = await this._manageable(id, user);
    if (!playlist.sourceUrl) throw new ValidationError('This playlist was made here, so there is nothing to update it from');
    const source = await this._read(playlist.sourceUrl);
    const categoryId = playlist.categoryId
      || (await models.TalkCategory.findOne({ order: [['name', 'ASC']], attributes: ['id'] }))?.id;
    if (!categoryId) throw new ValidationError('Pick a topic for this playlist first');
    const added = await sequelize.transaction(async (transaction) => {
      await models.TalkPlaylist.findByPk(playlist.id, { transaction, lock: transaction.LOCK.UPDATE });
      const { talkIds } = await this._talksForVideos(source.videos, categoryId, user, transaction);
      const current = (await this._items([playlist.id], { transaction })).map((i) => i.talkId);
      const fresh = [...new Set(talkIds)].filter((talkId) => !current.includes(talkId));
      if (fresh.length) await this._writeItems(playlist.id, [...current, ...fresh].slice(0, MAX_VIDEOS), transaction);
      return fresh.length;
    });
    return { playlist: await this.get(id, user), added };
  }
}

module.exports = new TalkPlaylistsService();
