import { Utils } from '../Utils';
import { Color } from '../Color';
import { type Attachment, VertexAttachment } from './Attachment';

export class PathAttachment extends VertexAttachment {
  lengths: Array<number> = [];
  closed = false;
  constantSpeed = false;
  color = new Color(1, 1, 1, 1);

  constructor(name: string) {
    super(name);
  }

  copy(): Attachment {
    const copy = new PathAttachment(this.name);
    this.copyTo(copy);
    copy.lengths = [];
    Utils.arrayCopy(this.lengths, 0, copy.lengths, 0, this.lengths.length);
    copy.closed = this.closed;
    copy.constantSpeed = this.constantSpeed;
    copy.color.setFromColor(this.color);
    return copy;
  }
}
