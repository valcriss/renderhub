import { CreateBucketCommand, HeadBucketCommand, type S3Client } from '@aws-sdk/client-s3';

type BucketClient = Pick<S3Client, 'send'>;

export async function checkBucket(s3: BucketClient, bucket: string): Promise<void> {
  await s3.send(new HeadBucketCommand({ Bucket: bucket }));
}

export async function ensureBucket(s3: BucketClient, bucket: string): Promise<void> {
  try {
    await checkBucket(s3, bucket);
    return;
  } catch (error) {
    if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode !== 404) throw error;
  }
  try {
    await s3.send(new CreateBucketCommand({ Bucket: bucket }));
  } catch (error) {
    // Another server instance may have created it between the two calls.
    if ((error as { name?: string }).name !== 'BucketAlreadyOwnedByYou') throw error;
  }
}
