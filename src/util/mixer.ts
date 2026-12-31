import { PlayList } from "./playlist";
import * as TrackUtils from "./trackutils";
import { logger } from "./logger";
import { normalizeDisplayTitle, normalizeTitle } from "./title";
import type SpotifyWebApi from "spotify-web-api-node";

type MixerCategory = {
  type: string;
  category: string;
  tracks: SpotifyApi.PlaylistTrackObject[];
};

/**
 * takes an object where each property is a categoery and each
 * value is an array of tracks
 *
 * Sorts categories based on number of tracks and returns an array of the
 * sorted values.
 *
 * @param {Object} categories
 */
const sortStats = function (categories: Record<string, MixerCategory>) {
  const arrayStats: MixerCategory[] = [];
  const singles: SpotifyApi.PlaylistTrackObject[] = [];

  for (const prop in categories) {
    if (!categories[prop]?.tracks) {
      continue;
    }

    if (categories[prop].tracks.length > 1) {
      logger.info(
        "category " +
          prop +
          " has " +
          categories[prop].tracks.length +
          " songs",
      );
      arrayStats.push({
        type: categories[prop].type,
        category: categories[prop].category,
        tracks: categories[prop].tracks,
      });
    } else {
      // combine single track artists
      const track = categories[prop].tracks[0];
      if (track) singles.push(track);
    }
  }

  arrayStats.sort(function (a, b) {
    if (a.tracks.length < b.tracks.length) {
      return 1;
    } else if (a.tracks.length > b.tracks.length) {
      return -1;
    } else {
      return 0;
    }
  });

  // shuffle and layout single artists last

  if (singles.length > 0) {
    TrackUtils.shuffle(singles);

    arrayStats.push({
      type: "artist",
      category: "[singles]",
      tracks: singles,
    });
  }

  return arrayStats;
};

const getCategoriesTrackCount = function (
  categories: Record<string, MixerCategory>,
) {
  let count = 0;
  for (const prop in categories) {
    count += categories[prop]?.tracks?.length ?? 0;
  }
  return count;
};

/**
 * Take the original track list and build arrays of "categories".  This could be any criteria, but for our
 * purposes, we are defining categories based on two criteria
 *
 * 1) duplicate song titles (remixes, live versions, covers by other artists, etc)
 * 2) artist name
 *
 * Each category will be an array of tracks that match that category.  The resulting categories will
 * then be sorted by size (number of tracks) so that we can lay them out in the playlist
 *
 * @param {Object} tracks array of spotify track objects
 * @returns
 */
const sortByCategories = async function (
  tracks: SpotifyApi.PlaylistTrackObject[],
) {
  const categories: Record<string, MixerCategory> = {};
  const titles: Record<string, SpotifyApi.PlaylistTrackObject[]> = {};
  const artists: SpotifyApi.PlaylistTrackObject[] = [];

  // build a map keyed off song titles; this will catch duplicate track titles
  for (const track of tracks) {
    const title = track.track?.name ? normalizeTitle(track.track.name) : "";
    const titleList = titles[title] ?? [];
    titleList.push(track);
    titles[title] = titleList;
  }

  // add duplicate title tracks as categories, singles go into a separate array of artists
  for (const title of Object.keys(titles)) {
    const titleList = titles[title];
    if (!titleList) {
      continue;
    }

    if (titleList.length > 1) {
      // if all of the duplicate tracks have the same artist, don't count it as a duplicate category
      const allSameArtist = titleList.every(
        (t) =>
          t.track?.artists?.[0]?.name ===
          titleList[0]?.track?.artists?.[0]?.name,
      );

      if (allSameArtist) {
        logger.info(
          `Found duplicate titles "${title}" for the same artist: ${titleList[0]?.track?.artists?.[0]?.name ?? ""}`,
        );

        // add the tracks to the artist list
        for (const t of titleList) {
          artists.push(t);
        }
      } else {
        logger.info(
          'Found duplicate title "' +
            title +
            '" with ' +
            titleList.length +
            " versions",
        );
        const name = normalizeDisplayTitle(titleList[0]?.track?.name ?? "");
        categories[title] = {
          type: "title",
          category: name,
          tracks: titleList,
        };
      }
    } else if (titleList.length === 1) {
      // put any single tracks into an artist list
      const track = titleList[0];
      if (track) {
        artists.push(track);
      } else {
        logger.error("Error: track is undefined for title ", title);
      }
    } else {
      logger.error("Error: title list length is zero for title ", title);
    }
  }

  // go through artists and categorize tracks by the same artist
  logger.info(
    "Found  " + artists.length + " non-duplicate title tracks in playlist",
  );
  for (const track of artists) {
    // logger.info('Retrieved track name:', track.track.name);
    // logger.info('Retrieved track artist:', track.track.artists);

    const trackArtists = track?.track?.artists;
    if (!trackArtists) {
      logger.error("Warning: no artists found for this track: ", track?.track);
      continue;
    }

    if (trackArtists && trackArtists.length > 1) {
      logger.error(
        "Warning: more than one artist in this track. Using first one in this list: ",
        trackArtists,
      );
    }
    const artist = trackArtists[0]?.name ?? "";
    // logger.info('Found artist name:', artist);

    const tracklist = categories[artist]?.tracks ?? [];
    tracklist.push(track);

    categories[artist] = {
      type: "artist",
      category: artist,
      tracks: tracklist,
    };
  }

  // double check we ended up with the same total number of tracks after building categories
  const count = getCategoriesTrackCount(categories);
  if (count !== tracks.length) {
    logger.error(
      `Error: track count mismatch!  Expected ${tracks.length} but got ${count}`,
    );
    throw new Error("Track count mismatch!");
  }
  logger.info(
    `Categorized ${count} tracks into ${Object.keys(categories).length} categories`,
  );

  const sortedCategories = sortStats(categories);
  return sortedCategories;
};

/**
 * This inserts a track in the playlist. If we happen to land on an empty slot, use it.
 * otherwise, search for the nearest empty spot in the list.
 *
 * @param {Array} list the list to place this track in
 * @param {Number} pos desired position for the track
 * @param {Object} track track to insert
 * @returns {Number} index where the track was placed
 */
const placeTrack = function (
  list: SpotifyApi.PlaylistTrackObject[],
  pos: number,
  track: SpotifyApi.PlaylistTrackObject,
) {
  if (!list[pos]) {
    list[pos] = track;
    return pos;
  }

  // if spot isn't empty, start looking for nearest empty spot higher
  for (let i = pos + 1; i < list.length; i++) {
    if (!list[i]) {
      logger.info(
        `Found empty spot at position ${i}, wanted track at position ${pos}`,
      );
      list[i] = track;
      return i;
    }
  }
  // if no empty spot higher, start looking for nearest empty spot lower
  for (let i = pos - 1; i >= 0; i--) {
    if (!list[i]) {
      logger.info(
        `Found empty spot at position ${i}, wanted track at position ${pos}`,
      );
      list[i] = track;
      return i;
    }
  }

  // we shouldn't get here since our array has enough slots for all tracks
  throw new Error(`No empty spot found for track at position ${pos}`);
};

/**
 * This returns the "to be" playlist order as an array.
 *
 * The input list of categories should be sorted by artist and song frequency,
 * with the most frequent artists/songs first.
 *
 * we define a "frame" as the section of the playlist that this track
 * can fall into.  The frame size is calculated by dividing the category's
 * number of tracks by the total playlist size.  This spaces out the
 * artist's songs across the playlist so that we avoid hearing the same
 * artist back to back.  So if there are 100 tracks total and this artist
 * has 10 songs in the playlist, then we have 10 "frames" where no more
 * than one of this artist's songs are placed.
 *
 * @param {Array} sortedCategories
 * @returns an array with the mixed playlist
 */
const buildPlaylist = function (sortedCategories: MixerCategory[]) {
  // first figure out how big the track list is
  let total = 0;
  for (const stat of sortedCategories) {
    total += stat.tracks.length;
  }

  // create an array to hold the mixed playlist, initially empty
  const mixList = new Array(total) as SpotifyApi.PlaylistTrackObject[];

  for (const category of sortedCategories) {
    // shuffle the tracks for this artist so we get
    // a different order each time
    if (category.tracks.length > 1) {
      TrackUtils.shuffle(category.tracks);
    }

    const frameSize = total / category.tracks.length;
    let trackNumber = 0;

    logger.info(`Framesize for category ${category.category}: ${frameSize}`);

    // distribute the tracks for this artist throughout the frame
    for (const track of category.tracks) {
      const framePos = Math.floor((trackNumber + 0.5) * frameSize);
      logger.info(
        `Category ${category.category}: total tracks ${total}, artist tracks ${category.tracks.length} frameSize ${frameSize} with pos ${framePos}`,
      );

      placeTrack(mixList, framePos, track);

      trackNumber++;
    }
  }

  // verify all of the tracks were placed correctly
  const finalMixList = mixList.filter((track) => track !== undefined);
  if (finalMixList.length !== mixList.length) {
    logger.error(
      `Final mixed playlist has ${finalMixList.length} tracks, expected ${mixList.length}`,
    );
  }
  return finalMixList;
};

/**
 * This class implements the shuffle algorithm.  It sorts by artist first,
 * randomizes the songs for that artist, then lays out the tracks roughly
 * spaced out so that you don't hear the same artist back to back.  This
 * repeats with other artists in decreasing frequency.  Finally one hit wonders
 * are combined, randomized and used to fill in any gaps in the play list.
 *
 * [djb 11/20/2025] - added duplicate titled tracks to the shuffle categories
 *
 * @param {Object} spotifyApi a configured SpotifyApi with a valid access token
 */
export class Mixer {
  snapshot_id: string | null = null;
  spotifyApi: SpotifyWebApi;

  constructor(spotifyApi: SpotifyWebApi) {
    this.spotifyApi = spotifyApi;
  }

  getPlayListDetails(playListId: string) {
    const playList = new PlayList(this.spotifyApi);
    return playList.getDetails(playListId);
  }

  getTracks(playListId: string) {
    const playList = new PlayList(this.spotifyApi);
    return playList.getTracks(playListId);
  }

  /**
   * catalog the tracks by same artist and same title so we can figure out how to lay out
   * a properly mixed playlist
   *
   * @param {Array} tracks array of tracks objects
   */
  async getMixedTrackList(playListId: string) {
    logger.debug("mixtracks snapshot_id = " + this.snapshot_id);

    const playList = new PlayList(this.spotifyApi);

    const trackList = await playList.getTracks(playListId).catch((err) => {
      throw err;
    });

    // save the snapshot state for this playList to avoid concurrent update issues
    logger.debug(
      `mixer.getTracks playListId ${playListId} snapshot_id : ${trackList.snapshot_id}`,
    );
    this.snapshot_id = trackList.snapshot_id;
    const tracks = trackList.tracks;

    const sortedStats = await sortByCategories(tracks);

    // logger.info("sorted stats: ", sortedStats);

    const mixList = buildPlaylist(sortedStats);
    TrackUtils.printTracks(mixList);

    logger.info("Original track list: ");
    TrackUtils.printTracks(tracks);

    // summarize the sorted stats and return those
    const categoryStats = [];
    for (const stat of sortedStats) {
      categoryStats.push({
        type: stat.type,
        category: stat.category,
        length: stat.tracks.length,
      });
    }

    return {
      before: tracks,
      after: mixList,
      categories: categoryStats,
    };
  }

  /**
   * reorder a track in the playlist
   *
   * @param {String} playListId spotify id for this playlist
   * @param {String} snapshotId returned from each call to Spotify; keeps in sync with spotify api
   * @param {Array} fromPlaylist starting playlist track order
   * @param {Array} toPlaylist desired playlist track order
   * @param {Number} trackIndex index of track in the toPlaylist to reorder
   * @returns snapshot_id this keeps calls to spotify api in sync
   */
  async reorderTrack(
    playListId: string,
    snapshot_id: string | null,
    fromPlaylist: SpotifyApi.PlaylistTrackObject[],
    toPlaylist: SpotifyApi.PlaylistTrackObject[],
    trackIndex: number,
  ) {
    if (trackIndex < 0 || trackIndex >= toPlaylist.length) {
      throw new Error("trackIndex out of range");
    }

    // process the current track
    const track = toPlaylist[trackIndex];
    logger.debug(
      "Position " + trackIndex + ". Placing track " + track?.track?.name,
    );

    if (!track) {
      throw new Error("Invalid track at index " + trackIndex);
    }

    // find this track in the from list
    const index = TrackUtils.findTrackIndex(track, fromPlaylist);
    logger.debug("Found track " + track?.track?.name + " at " + index);

    if (index < 0 || index >= fromPlaylist.length) {
      logger.error("Error: couldn't find track!");
      throw new Error("Couldn't find track!");
    }

    if (index !== trackIndex) {
      // do the move of the track to its new position
      const playList = new PlayList(this.spotifyApi);

      const body = await playList
        .reorderTrack(playListId, index, trackIndex, this.snapshot_id ?? "")
        .catch((err) => {
          throw err;
        });

      // store the returned snapshot_id for the next call
      snapshot_id = body.snapshot_id;

      // update the local from array to match
      TrackUtils.moveTrack(fromPlaylist, index, trackIndex);
      logger.debug("Moved track at " + index + " to before " + trackIndex);
    } else {
      logger.debug(
        "Got lucky! track already in order.  No action required. ",
        track.track?.name,
      );
    }

    return snapshot_id;
  }

  /**
   * reorder the play list
   *
   * @param {String} playListId
   * @param {Array} fromPlaylist original play list order
   * @param {Array} toPlaylist new playlist order
   * @param {Function} progressCallback (optional) callback function to update progress
   */
  async reorderPlaylist(
    playListId: string,
    fromPlaylist: SpotifyApi.PlaylistTrackObject[],
    toPlaylist: SpotifyApi.PlaylistTrackObject[],
    progressCallback?: (current: number, total: number) => void,
  ) {
    for (let i = 0; i < toPlaylist.length; i++) {
      this.snapshot_id = await this.reorderTrack(
        playListId,
        this.snapshot_id,
        fromPlaylist,
        toPlaylist,
        i,
      ).catch((err) => {
        throw err;
      });

      if (progressCallback) {
        // if supplied, call the callback function to update progress
        progressCallback(i + 1, toPlaylist.length);
      }
    }

    logger.info("Final re-ordered track list: ");
    TrackUtils.printTracks(fromPlaylist);
  }
}
