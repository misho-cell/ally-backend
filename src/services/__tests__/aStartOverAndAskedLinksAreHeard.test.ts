import { ownerStartsOver } from '../ownerStartsOver';
import { ownerAskedForLinks } from '../publicContacts';

/** Giorgi, 3 Dec (thread 86627): „start over" and „where is the link?" were not heard. */
describe('the owner saying to start over', () => {
  it.each([
    'დაივიწყე ყველა წინა მიმოწერა. არ გადაამოწმო რა გაქვს ადრე ნათქვამი. დაიწყე თავიდან…',
    'დაივიწყე ძველი მინოწერა. დაიწყე თავიდან',
    'თავიდან დავიწყოთ, ინტერიერის დიზაინერი მინდა',
    'Forget everything and start over: I need an interior designer',
    'Let us start from scratch',
  ])('is heard in „%s"', (line) => {
    expect(ownerStartsOver(line)).toBe(true);
  });

  it.each([
    'ინტერიერის დიზაინერი მინდა კერძო სახლისთვის თბილისში',
    'მეტი ვერავინ ნახე?',
    'I need an interior designer in Tbilisi',
  ])('is not read into „%s"', (line) => {
    expect(ownerStartsOver(line)).toBe(false);
  });
});

describe('the owner asking for links', () => {
  it.each([
    'შეგიძლია მათი ნამუშევრები მაჩვენო ?',
    'აბა ბმული ?',
    'ლინკი გამომიგზავნე',
    'მათი საიტი მომეცი',
    'Can you send me their portfolio?',
    'Where is the link?',
  ])('is heard in „%s"', (line) => {
    expect(ownerAskedForLinks(line)).toBe(true);
  });

  it.each([
    'მეტი ვერავინ ნახე?',
    'ინტერიერის დიზაინერი მინდა კერძო სახლისთვის თბილისში',
    'Who else did you find?',
  ])('is not read into „%s"', (line) => {
    expect(ownerAskedForLinks(line)).toBe(false);
  });
});
