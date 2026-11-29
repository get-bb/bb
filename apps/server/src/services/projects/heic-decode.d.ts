declare module "heic-decode" {
  interface DecodedHeifImage {
    width: number;
    height: number;
    data: Uint8ClampedArray;
  }

  export default function decode(input: {
    buffer: Uint8Array;
  }): Promise<DecodedHeifImage>;
}
