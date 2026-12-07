/**
 * Plays sound events (`.mosim/content/audio/events.json`) through Phaser's sound manager: picks a clip
 * from the event (pitch range, cooldown, bus volume), loads it on first use, and ducks buses.
 */
import type Phaser from "phaser";
import type { SoundPlay } from "../core/audio";
import type { MosimRuntime } from "../core/runtime";
import type { Assets } from "./assets";

type Sound = Phaser.Sound.BaseSound & { volume: number; setVolume?: (v: number) => unknown };

export class SoundPlayer {
  private music: { id: string; sound: Sound } | undefined;
  private ducked = new Map<string, number>();

  constructor(
    private readonly scene: () => Phaser.Scene,
    private readonly runtime: MosimRuntime,
    private readonly assets: Assets,
  ) {}

  /** Plays a one-shot sound event. Unknown events warn in dev (and show in Mosim's checks). */
  play(id: string): void {
    if (!this.runtime.sounds.has(id)) {
      this.runtime.warn(`no sound event "${id}" in audio/events.json`);
      return;
    }
    const play = this.runtime.sounds.pick(id);
    if (play) this.start(play, false);
  }

  /** Starts a looping music event, replacing the current one with a cross-fade. */
  playMusic(id: string): void {
    if (this.music?.id === id) return;
    if (!this.runtime.sounds.has(id)) {
      this.runtime.warn(`no music event "${id}" in audio/events.json`);
      return;
    }
    const play = this.runtime.sounds.pick(id);
    if (!play) return;
    this.stopMusic(play.fade);
    this.start({ ...play, loop: true }, true);
  }

  stopMusic(fade = 400): void {
    const m = this.music;
    this.music = undefined;
    if (!m) return;
    const scene = this.scene();
    scene.tweens.add({
      targets: m.sound,
      volume: 0,
      duration: fade,
      onComplete: () => m.sound.destroy(),
    });
  }

  private start(play: SoundPlay, isMusic: boolean): void {
    const scene = this.scene();
    const go = () => {
      const s = scene.sound;
      if (!s || !scene.cache.audio.exists(play.clip)) return;
      const volume = play.volume * (this.ducked.get(play.bus) ?? 1);
      const sound = s.add(play.clip, {
        volume: play.fade > 0 ? 0 : volume,
        rate: play.rate,
        loop: play.loop,
      }) as Sound;
      sound.play();
      if (play.fade > 0) scene.tweens.add({ targets: sound, volume, duration: play.fade });
      if (isMusic) this.music = { id: play.event, sound };
      else sound.once("complete", () => sound.destroy());
      this.duck(play.bus, sound);
    };
    if (this.assets.audio(scene, play.clip, go)) go();
  }

  /** Lowers buses that duck under `bus` while `sound` plays. */
  private duck(bus: string, sound: Sound): void {
    const rules = this.runtime.sounds.duckedBy(bus);
    if (rules.length === 0) return;
    for (const r of rules) {
      this.ducked.set(r.bus, r.amount);
      if (this.music && r.bus === "music") {
        this.scene().tweens.add({
          targets: this.music.sound,
          volume: this.music.sound.volume * r.amount,
          duration: r.fade,
        });
      }
    }
    sound.once("complete", () => {
      for (const r of rules) {
        this.ducked.delete(r.bus);
        if (this.music && r.bus === "music") {
          const level =
            this.runtime.sounds.busLevel("music") * this.runtime.sounds.busLevel("master");
          this.scene().tweens.add({ targets: this.music.sound, volume: level, duration: r.fade });
        }
      }
    });
  }
}
