import { afterEach, describe, expect, it, vi } from 'vitest'
import { aboutVideo, hostedVideo, poster } from './hosted'

const id = 'aqz-KE-bpKQ'
const youtube = `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&playsinline=1&rel=0`
const vimeo = 'https://player.vimeo.com/video/76979871?autoplay=1&dnt=1'

describe('a video on another site', () => {
  it('is known by any of its addresses', () => {
    for (const address of [
      `https://www.youtube.com/watch?v=${id}`,
      `http://youtube.com/watch?app=desktop&v=${id}&list=PL1`,
      `https://m.youtube.com/watch?v=${id}`,
      `https://music.youtube.com/watch?v=${id}`,
      `https://youtu.be/${id}?si=share`,
      `https://www.youtube.com/shorts/${id}`,
      `https://www.youtube.com/live/${id}?feature=share`,
      `https://www.youtube.com/embed/${id}`,
      `https://www.youtube-nocookie.com/embed/${id}`,
    ])
      expect(hostedVideo(address)?.player, address).toBe(youtube)
    for (const address of [
      'https://vimeo.com/76979871',
      'https://vimeo.com/channels/staffpicks/76979871',
      'https://player.vimeo.com/video/76979871',
    ])
      expect(hostedVideo(address)?.player, address).toBe(vimeo)
  })

  it('starts where the link says', () => {
    expect(hostedVideo(`https://youtu.be/${id}?t=90`)?.player).toBe(youtube + '&start=90')
    expect(hostedVideo(`https://www.youtube.com/watch?v=${id}&t=1h2m3s`)?.player).toBe(
      youtube + '&start=3723',
    )
    expect(hostedVideo(`https://www.youtube.com/embed/${id}?start=30`)?.player).toBe(youtube + '&start=30')
    expect(hostedVideo(`https://youtu.be/${id}?t=soon`)?.player).toBe(youtube)
    expect(hostedVideo('https://vimeo.com/76979871#t=1m30s')?.player).toBe(vimeo + '#t=90s')
  })

  it('keeps the key of an unlisted video', () => {
    for (const address of [
      'https://vimeo.com/76979871/abcdef1234',
      'https://player.vimeo.com/video/76979871?h=abcdef1234',
    ]) {
      const video = hostedVideo(address)
      expect(video?.player).toBe(vimeo + '&h=abcdef1234')
      expect(video?.about).toContain(encodeURIComponent('https://vimeo.com/76979871/abcdef1234'))
    }
  })

  it('is nothing else on these sites, and nothing on others', () => {
    for (const address of [
      'https://www.youtube.com/@Blender',
      'https://www.youtube.com/playlist?list=PL123',
      'https://www.youtube.com/watch?v=../../redirect',
      'https://vimeo.com/about',
      'https://vimeo.com/76979871?h=%22%3E',
      `https://notyoutube.com/watch?v=${id}`,
      `https://youtube.com.example.org/watch?v=${id}`,
      `https://example.org/youtube.com/watch?v=${id}`,
      'https://example.org/vimeo/76979871',
      `youtube.com/watch?v=${id}`,
      'assets/youtube.mp4',
    ])
      expect(hostedVideo(address), address).toBeUndefined()
  })
})

describe('what a site tells about a video', () => {
  afterEach(() => vi.restoreAllMocks())
  const answer = (body: object, status = 200) =>
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(body, { status }))

  it('is asked for once', async () => {
    const fetch = answer({ title: 'Lake', thumbnail_url: 'https://i.vimeocdn.com/lake' })
    const video = hostedVideo('https://vimeo.com/1000')!
    expect((await aboutVideo(video)).title).toBe('Lake')
    expect(await poster(video)).toBe('https://i.vimeocdn.com/lake')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch.mock.calls[0][1]).toMatchObject({ credentials: 'omit' })
  })

  it('is asked for again after a failure', async () => {
    const video = hostedVideo('https://vimeo.com/2000')!
    answer({}, 403)
    await expect(aboutVideo(video)).rejects.toThrow('private')
    answer({ title: 'Back' })
    expect((await aboutVideo(video)).title).toBe('Back')
  })

  it('needs a picture on a secure address', async () => {
    answer({ title: 'Lake', thumbnail_url: 'javascript:alert(1)' })
    await expect(poster(hostedVideo('https://vimeo.com/3000')!)).rejects.toThrow('No picture')
  })
})
