import { Color } from '../Color';
import { type Attachment, VertexAttachment } from './Attachment';

export class BoundingBoxAttachment extends VertexAttachment {
  color = new Color(1, 1, 1, 1);

  constructor(name: string) {
    super(name);
  }

  copy(): Attachment {
    const copy = new BoundingBoxAttachment(this.name);
    this.copyTo(copy);
    copy.color.setFromColor(this.color);
    return copy;
  }
}
