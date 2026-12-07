// Level: a fixture scene written the plain-Phaser way (doc 25).
import Phaser from "phaser";

const COIN_Y = 0x120;

export class Level extends Phaser.Scene {
  create() {
    const { width } = this.scale;
    const dino = this.add.image(640, 288, "dino").setScale(2);
    dino.setOrigin(.5, 1);
    for (let i = 0; i < 5; i++) {
      this.add.image(100 + i * 50, COIN_Y, 'coin');
    }
    this.add.text(width / 2, 40, "Score", { fontSize: "32px", color: "#ffffff" });
    this.add.rectangle(10, 10, 64, 32, 0x5b8cff);
  }
}
